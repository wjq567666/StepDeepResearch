import asyncio
import logging
import uuid
import json
import os
from datetime import datetime
from pathlib import Path
from typing import Optional, List

import uvicorn
from agentkit.trace import SpanContext, Tracer
from fastapi import FastAPI, Request, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.websockets import WebSocket
from pydantic import BaseModel, ValidationError
from starlette.middleware.base import BaseHTTPMiddleware

from cortex.agents.types import AgentConfig
from cortex.orchestrator.orchestrator import Orchestrator, OrchMode
from cortex.orchestrator.types import AgentEvent, AgentEventType
from cortex.server.channel.ws_channel import WebSocketChannel
from cortex.server.log.log import setup_logging
from cortex.server.log.trace import set_trace_id

setup_logging()
logger = logging.getLogger(__name__)


class LogEntry(BaseModel):
    time: str
    level: str
    traceid: Optional[str] = None
    name: str
    msg: str
    exc_info: Optional[str] = None


class LogFilter(BaseModel):
    level: Optional[str] = None
    traceid: Optional[str] = None
    name: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None


def extract_and_set_trace_id(headers: dict) -> str:
    """
    Extract x-step-trace from headers, auto-generate UUID if not present,
    and set it to ContextVar

    Args:
        headers: HTTP headers dict

    Returns:
        trace_id string
    """
    trace_id = headers.get("Step-Trace-ID")
    if not trace_id:
        trace_id = str(uuid.uuid4())

    set_trace_id(trace_id)
    return trace_id


class TraceMiddleware(BaseHTTPMiddleware):
    """Extract x-step-trace from HTTP header and inject into log context, auto-generate if not present"""

    async def dispatch(self, request: Request, call_next):
        # Use unified function to extract and set trace_id
        extract_and_set_trace_id(request.headers)
        response = await call_next(request)
        return response


class HttpServer:
    orch: Orchestrator
    tracer: Tracer

    def __init__(self, orch: Orchestrator, tracer: Tracer):
        self.orch = orch
        self.tracer = tracer

    def _read_log_files(self, log_dir: str = "./logs") -> List[LogEntry]:
        """读取日志文件并返回结构化的日志条目"""
        log_entries = []
        log_path = Path(log_dir)
        
        if not log_path.exists():
            return log_entries
            
        # 读取当天的日志文件
        today = datetime.now().strftime('%Y%m%d')
        log_file = log_path / f"server_{today}.log"
        
        if not log_file.exists():
            return log_entries
            
        try:
            with open(log_file, 'r', encoding='utf-8') as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                        
                    try:
                        log_data = json.loads(line)
                        log_entry = LogEntry(
                            time=log_data.get('time', ''),
                            level=log_data.get('level', 'INFO'),
                            traceid=log_data.get('traceid'),
                            name=log_data.get('name', ''),
                            msg=log_data.get('msg', ''),
                            exc_info=log_data.get('exc_info')
                        )
                        log_entries.append(log_entry)
                    except (json.JSONDecodeError, KeyError):
                        # 忽略无法解析的行
                        continue
        except Exception as e:
            logger.error(f"Error reading log file {log_file}: {e}")
            
        return log_entries

    def _filter_logs(self, logs: List[LogEntry], log_filter: LogFilter) -> List[LogEntry]:
        """根据过滤条件筛选日志"""
        filtered_logs = logs
        
        if log_filter.level:
            filtered_logs = [log for log in filtered_logs if log.level == log_filter.level.upper()]
            
        if log_filter.traceid:
            filtered_logs = [log for log in filtered_logs if log.traceid == log_filter.traceid]
            
        if log_filter.name:
            filtered_logs = [log for log in filtered_logs if log_filter.name.lower() in log.name.lower()]
            
        if log_filter.start_time:
            filtered_logs = [log for log in filtered_logs if log.time >= log_filter.start_time]
            
        if log_filter.end_time:
            filtered_logs = [log for log in filtered_logs if log.time <= log_filter.end_time]
            
        return filtered_logs

    async def start(self, host: str = "0.0.0.0", port: int = 8008) -> None:
        app = self._build_app()
        logger.info("Starting HTTP server, listening on 0.0.0.0:8008")
        # Configure uvicorn to use Python logging
        server_config = uvicorn.Config(
            app,
            host=host,
            port=port,
            log_config=None,  # Disable uvicorn default log config
            access_log=True,  # Enable access log
        )
        await uvicorn.Server(server_config).serve()

    def _build_app(self) -> FastAPI:
        app = FastAPI(title="Agent Server")

        # Add CORS middleware, support cross-origin requests from any domain
        app.add_middleware(
            CORSMiddleware,
            allow_origins=["*"],  # Allow all domains
            allow_credentials=True,
            allow_methods=["*"],  # Allow all HTTP methods
            allow_headers=["*"],  # Allow all request headers
        )

        # Add Trace middleware to extract trace_id from x-step-trace header and inject into log
        app.add_middleware(TraceMiddleware)

        @app.get("/agents")
        async def list_agents() -> list[AgentConfig]:
            return self.orch.list_agents()

        @app.websocket("/multi/ws/{agent_name}/{context_id}")
        async def multi_call(websocket: WebSocket, agent_name: str, context_id: str):
            await websocket_handler(websocket, agent_name, context_id, OrchMode.MULTI)

        @app.websocket("/single/ws/{agent_name}/{context_id}")
        async def single_call(websocket: WebSocket, agent_name: str, context_id: str):
            await websocket_handler(websocket, agent_name, context_id, OrchMode.SINGLE)

        @app.post("/multi/sse/{agent_name}/{context_id}")
        async def multi_call_sse(agent_name: str, context_id: str, request: AgentEvent):
            return StreamingResponse(
                sse_handler(
                    agent_name, context_id, OrchMode.MULTI, request
                ),  # Async generator (core)
                media_type="text/event-stream",  # SSE response type
                headers={
                    "Cache-Control": "no-cache",
                    "Connection": "keep-alive",
                    # Cross-origin support (needed if frontend and backend have different domains)
                    "Access-Control-Allow-Origin": "*",
                    "Access-Control-Allow-Credentials": "true",
                },
            )

        @app.post("/single/sse/{agent_name}/{context_id}")
        async def single_call_sse(
            agent_name: str, context_id: str, request: AgentEvent
        ):
            return StreamingResponse(
                sse_handler(
                    agent_name, context_id, OrchMode.SINGLE, request
                ),  # Async generator (core)
                media_type="text/event-stream",  # SSE response type
                headers={
                    "Cache-Control": "no-cache",
                    "Connection": "keep-alive",
                    # Cross-origin support (needed if frontend and backend have different domains)
                    "Access-Control-Allow-Origin": "*",
                    "Access-Control-Allow-Credentials": "true",
                },
            )

        async def websocket_handler(
            websocket: WebSocket, agent_name: str, context_id: str, mode: OrchMode
        ):
            # Use unified function to extract and set trace_id from headers
            extract_and_set_trace_id(websocket.headers)

            await websocket.accept()

            channel = WebSocketChannel(websocket)
            task_id = str(uuid.uuid4())
            request = AgentEvent.model_validate(await channel.receive())
            if request.task_id is None:
                request.task_id = task_id
            if request.type != AgentEventType.REQUEST:
                raise ValueError("first event type must be request")

            async def send_to_agent_loop():
                while True:
                    try:
                        data = await channel.receive()
                        event = AgentEvent.model_validate(data)
                        await self.orch.send_event(event)
                    except ValidationError as e:
                        logger.error(f"Pydantic validation error: {e}")
                        continue

            async def send_to_client_loop():
                ctx = SpanContext(tracer=self.tracer, app_name=agent_name)
                with ctx.span(name=f"orchestrator_{agent_name}_{context_id}"):
                    async for event in self.orch.run(
                        agent_name, request, request.request.config, mode, context_id
                    ):
                        logger.warning(f'event: {event.model_dump()}')
                        await channel.send(event.model_dump())

            agent_task = asyncio.create_task(
                send_to_client_loop(), name="send_to_client_loop"
            )
            recv_task = asyncio.create_task(
                send_to_agent_loop(), name="send_to_agent_loop"
            )

            done, pending = await asyncio.wait(
                [recv_task, agent_task], return_when=asyncio.FIRST_COMPLETED
            )
            for task in pending:
                logger.info(f"Cancelling pending task: {task.get_name()}")
                task.cancel()

            for task in done:
                try:
                    task.result()
                    logger.info(f"Completed task: {task.get_name()}")
                except Exception as e:
                    logger.error(f"Task error in {task.get_name()}: {e}", exc_info=True)

            await channel.close()
            logger.info("WebSocket connection closed")

        async def sse_handler(
            agent_name: str, context_id: str, mode: OrchMode, request: AgentEvent
        ):
            ctx = SpanContext(tracer=self.tracer, app_name=agent_name)
            with ctx.span(name=f"http_sse_handler_{agent_name}_{context_id}"):
                config = None
                if request.request is not None:
                    config = request.request.config
                async for event in self.orch.run(
                    agent_name, request, config, mode, context_id
                ):
                    yield f"data: {event.model_dump_json()}\n\n"

        @app.get("/health")
        async def health_check() -> dict[str, str]:
            return {"status": "ok"}

        @app.get("/logs", response_model=List[LogEntry])
        async def get_logs(
            level: Optional[str] = Query(None, description="日志级别过滤 (ERROR, WARNING, INFO)"),
            traceid: Optional[str] = Query(None, description="TraceID 过滤"),
            name: Optional[str] = Query(None, description="模块名称过滤"),
            start_time: Optional[str] = Query(None, description="开始时间过滤"),
            end_time: Optional[str] = Query(None, description="结束时间过滤"),
            limit: int = Query(100, description="返回日志数量限制"),
            offset: int = Query(0, description="偏移量")
        ):
            """获取结构化日志数据"""
            log_filter = LogFilter(
                level=level,
                traceid=traceid,
                name=name,
                start_time=start_time,
                end_time=end_time
            )
            
            logs = self._read_log_files()
            filtered_logs = self._filter_logs(logs, log_filter)
            
            # 按时间倒序排列
            filtered_logs.sort(key=lambda x: x.time, reverse=True)
            
            # 分页
            total = len(filtered_logs)
            paginated_logs = filtered_logs[offset:offset + limit]
            
            return paginated_logs

        @app.get("/logs/trace/{traceid}", response_model=List[LogEntry])
        async def get_logs_by_traceid(traceid: str):
            """根据TraceID获取所有相关日志"""
            logs = self._read_log_files()
            trace_logs = [log for log in logs if log.traceid == traceid]
            trace_logs.sort(key=lambda x: x.time)
            return trace_logs

        @app.get("/logs/stats")
        async def get_log_stats():
            """获取日志统计信息"""
            logs = self._read_log_files()
            
            stats = {
                "total": len(logs),
                "by_level": {},
                "by_traceid": {},
                "latest_logs": []
            }
            
            for log in logs:
                # 按级别统计
                level = log.level
                stats["by_level"][level] = stats["by_level"].get(level, 0) + 1
                
                # 按TraceID统计
                if log.traceid:
                    traceid = log.traceid
                    stats["by_traceid"][traceid] = stats["by_traceid"].get(traceid, 0) + 1
            
            # 最新的10条日志
            latest = sorted(logs, key=lambda x: x.time, reverse=True)[:10]
            stats["latest_logs"] = [
                {
                    "time": log.time,
                    "level": log.level,
                    "traceid": log.traceid,
                    "name": log.name,
                    "msg": log.msg[:100] + "..." if len(log.msg) > 100 else log.msg
                }
                for log in latest
            ]
            
            return stats

        return app
