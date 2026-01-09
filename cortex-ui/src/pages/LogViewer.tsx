import React, { useState, useEffect } from 'react';
import {
  Card,
  Table,
  Input,
  Select,
  Button,
  Space,
  Tag,
  Modal,
  Typography,
  Row,
  Col,
  Statistic,
  Tooltip,
  message,
  Drawer,
  Timeline,
  Empty
} from 'antd';
import {
  SearchOutlined,
  ReloadOutlined,
  BugOutlined,
  ExclamationCircleOutlined,
  InfoCircleOutlined,
  CodeOutlined,
  BranchesOutlined
} from '@ant-design/icons';
import axios from 'axios';

const { Title, Text, Paragraph } = Typography;
const { Option } = Select;
const { Search } = Input;

interface LogEntry {
  time: string;
  level: string;
  traceid?: string;
  name: string;
  msg: string;
  exc_info?: string;
}

interface LogStats {
  total: number;
  by_level: Record<string, number>;
  by_traceid: Record<string, number>;
  latest_logs: Array<{
    time: string;
    level: string;
    traceid?: string;
    name: string;
    msg: string;
  }>;
}

const LogViewer: React.FC = () => {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [stats, setStats] = useState<LogStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState({
    level: undefined as string | undefined,
    traceid: '',
    name: '',
    start_time: '',
    end_time: ''
  });
  const [pagination, setPagination] = useState({
    current: 1,
    pageSize: 50,
    total: 0
  });
  const [selectedTraceLogs, setSelectedTraceLogs] = useState<LogEntry[]>([]);
  const [traceDrawerVisible, setTraceDrawerVisible] = useState(false);
  const [stackModalVisible, setStackModalVisible] = useState(false);
  const [selectedStack, setSelectedStack] = useState<string>('');

  const API_BASE_URL = 'http://localhost:8008';

  const fetchLogs = async (page = 1) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (filters.level) params.append('level', filters.level);
      if (filters.traceid) params.append('traceid', filters.traceid);
      if (filters.name) params.append('name', filters.name);
      if (filters.start_time) params.append('start_time', filters.start_time);
      if (filters.end_time) params.append('end_time', filters.end_time);
      params.append('limit', String(pagination.pageSize));
      params.append('offset', String((page - 1) * pagination.pageSize));

      const response = await axios.get(`${API_BASE_URL}/logs?${params}`);
      setLogs(response.data);
      setPagination(prev => ({ ...prev, current: page }));
    } catch (error) {
      message.error('获取日志失败');
      console.error('Error fetching logs:', error);
    } finally {
      setLoading(false);
    }
  };

  const fetchStats = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/logs/stats`);
      setStats(response.data);
    } catch (error) {
      console.error('Error fetching stats:', error);
    }
  };

  const fetchTraceLogs = async (traceid: string) => {
    try {
      const response = await axios.get(`${API_BASE_URL}/logs/trace/${traceid}`);
      setSelectedTraceLogs(response.data);
      setTraceDrawerVisible(true);
    } catch (error) {
      message.error('获取Trace日志失败');
      console.error('Error fetching trace logs:', error);
    }
  };

  useEffect(() => {
    fetchLogs();
    fetchStats();
  }, []);

  useEffect(() => {
    fetchLogs(1);
  }, [filters]);

  const getLevelIcon = (level: string) => {
    switch (level) {
      case 'ERROR':
        return <BugOutlined style={{ color: '#ff4d4f' }} />;
      case 'WARNING':
        return <ExclamationCircleOutlined style={{ color: '#faad14' }} />;
      case 'INFO':
        return <InfoCircleOutlined style={{ color: '#1890ff' }} />;
      default:
        return <InfoCircleOutlined style={{ color: '#52c41a' }} />;
    }
  };

  const getLevelColor = (level: string) => {
    switch (level) {
      case 'ERROR':
        return 'red';
      case 'WARNING':
        return 'orange';
      case 'INFO':
        return 'blue';
      default:
        return 'green';
    }
  };

  const columns = [
    {
      title: '时间',
      dataIndex: 'time',
      key: 'time',
      width: 180,
      render: (time: string) => (
        <Text code style={{ fontSize: '12px' }}>{time}</Text>
      )
    },
    {
      title: '级别',
      dataIndex: 'level',
      key: 'level',
      width: 100,
      render: (level: string) => (
        <Tag color={getLevelColor(level)} icon={getLevelIcon(level)}>
          {level}
        </Tag>
      )
    },
    {
      title: 'TraceID',
      dataIndex: 'traceid',
      key: 'traceid',
      width: 240,
      render: (traceid: string) => (
        traceid ? (
          <Button
            type="link"
            size="small"
            onClick={() => fetchTraceLogs(traceid)}
            icon={<BranchesOutlined />}
          >
            {traceid.substring(0, 8)}...
          </Button>
        ) : (
          <Text type="secondary">-</Text>
        )
      )
    },
    {
      title: '模块',
      dataIndex: 'name',
      key: 'name',
      width: 250,
      render: (name: string) => (
        <Text code style={{ fontSize: '12px' }}>{name}</Text>
      )
    },
    {
      title: '消息',
      dataIndex: 'msg',
      key: 'msg',
      render: (msg: string) => (
        <Tooltip title={msg}>
          <Text ellipsis style={{ maxWidth: '300px' }}>{msg}</Text>
        </Tooltip>
      )
    },
    {
      title: '操作',
      key: 'actions',
      width: 100,
      render: (_: any, record: LogEntry) => (
        <Space>
          {record.exc_info && (
            <Button
              type="link"
              size="small"
              icon={<CodeOutlined />}
              onClick={() => {
                setSelectedStack(record.exc_info!);
                setStackModalVisible(true);
              }}
            >
              堆栈
            </Button>
          )}
        </Space>
      )
    }
  ];

  return (
    <div style={{ padding: '24px' }}>
      <Title level={2}>🔍 日志查看器</Title>
      
      {/* 统计信息 */}
      {stats && (
        <Row gutter={16} style={{ marginBottom: '24px' }}>
          <Col span={6}>
            <Card>
              <Statistic
                title="总日志数"
                value={stats.total}
                prefix={<InfoCircleOutlined />}
              />
            </Card>
          </Col>
          <Col span={6}>
            <Card>
              <Statistic
                title="错误数"
                value={stats.by_level.ERROR || 0}
                valueStyle={{ color: '#ff4d4f' }}
                prefix={<BugOutlined />}
              />
            </Card>
          </Col>
          <Col span={6}>
            <Card>
              <Statistic
                title="警告数"
                value={stats.by_level.WARNING || 0}
                valueStyle={{ color: '#faad14' }}
                prefix={<ExclamationCircleOutlined />}
              />
            </Card>
          </Col>
          <Col span={6}>
            <Card>
              <Statistic
                title="信息数"
                value={stats.by_level.INFO || 0}
                valueStyle={{ color: '#1890ff' }}
                prefix={<InfoCircleOutlined />}
              />
            </Card>
          </Col>
        </Row>
      )}

      {/* 过滤器 */}
      <Card style={{ marginBottom: '24px' }}>
        <Title level={4}>🔎 过滤条件</Title>
        <Row gutter={16}>
          <Col span={4}>
            <Select
              placeholder="日志级别"
              value={filters.level}
              onChange={(value) => setFilters(prev => ({ ...prev, level: value }))}
              allowClear
              style={{ width: '100%' }}
            >
              <Option value="ERROR">ERROR</Option>
              <Option value="WARNING">WARNING</Option>
              <Option value="INFO">INFO</Option>
              <Option value="DEBUG">DEBUG</Option>
            </Select>
          </Col>
          <Col span={6}>
            <Search
              placeholder="TraceID"
              value={filters.traceid}
              onChange={(e) => setFilters(prev => ({ ...prev, traceid: e.target.value }))}
              onSearch={() => fetchLogs(1)}
              style={{ width: '100%' }}
            />
          </Col>
          <Col span={6}>
            <Search
              placeholder="模块名称"
              value={filters.name}
              onChange={(e) => setFilters(prev => ({ ...prev, name: e.target.value }))}
              onSearch={() => fetchLogs(1)}
              style={{ width: '100%' }}
            />
          </Col>
          <Col span={4}>
            <Input
              placeholder="开始时间"
              value={filters.start_time}
              onChange={(e) => setFilters(prev => ({ ...prev, start_time: e.target.value }))}
            />
          </Col>
          <Col span={4}>
            <Space>
              <Button
                type="primary"
                icon={<SearchOutlined />}
                onClick={() => fetchLogs(1)}
                loading={loading}
              >
                搜索
              </Button>
              <Button
                icon={<ReloadOutlined />}
                onClick={() => {
                  setFilters({
                    level: undefined,
                    traceid: '',
                    name: '',
                    start_time: '',
                    end_time: ''
                  });
                  fetchLogs(1);
                }}
              >
                重置
              </Button>
            </Space>
          </Col>
        </Row>
      </Card>

      {/* 日志表格 */}
      <Card>
        <Table
          columns={columns}
          dataSource={logs}
          rowKey={(record, index) => `${record.time}-${index}`}
          loading={loading}
          pagination={{
            ...pagination,
            showSizeChanger: true,
            showQuickJumper: true,
            showTotal: (total, range) =>
              `第 ${range[0]}-${range[1]} 条，共 ${total} 条`,
            onChange: (page, pageSize) => {
              setPagination(prev => ({ ...prev, current: page, pageSize }));
              fetchLogs(page);
            }
          }}
          size="small"
        />
      </Card>

      {/* TraceID 详情抽屉 */}
      <Drawer
        title={`TraceID 日志详情 - ${selectedTraceLogs[0]?.traceid}`}
        placement="right"
        width={800}
        onClose={() => setTraceDrawerVisible(false)}
        open={traceDrawerVisible}
      >
        {selectedTraceLogs.length > 0 ? (
          <Timeline>
            {selectedTraceLogs.map((log, index) => (
              <Timeline.Item
                key={index}
                color={getLevelColor(log.level)}
                dot={getLevelIcon(log.level)}
              >
                <Card size="small" style={{ marginBottom: '8px' }}>
                  <div style={{ marginBottom: '8px' }}>
                    <Text code style={{ fontSize: '12px' }}>{log.time}</Text>
                    <Tag color={getLevelColor(log.level)} style={{ marginLeft: '8px' }}>
                      {log.level}
                    </Tag>
                  </div>
                  <div style={{ marginBottom: '8px' }}>
                    <Text code style={{ fontSize: '12px' }}>{log.name}</Text>
                  </div>
                  <Paragraph>{log.msg}</Paragraph>
                  {log.exc_info && (
                    <Button
                      type="link"
                      size="small"
                      icon={<CodeOutlined />}
                      onClick={() => {
                        setSelectedStack(log.exc_info!);
                        setStackModalVisible(true);
                      }}
                    >
                      查看堆栈
                    </Button>
                  )}
                </Card>
              </Timeline.Item>
            ))}
          </Timeline>
        ) : (
          <Empty description="暂无日志" />
        )}
      </Drawer>

      {/* 堆栈信息模态框 */}
      <Modal
        title="🔧 错误堆栈信息"
        open={stackModalVisible}
        onCancel={() => setStackModalVisible(false)}
        footer={[
          <Button key="close" onClick={() => setStackModalVisible(false)}>
            关闭
          </Button>
        ]}
        width={1000}
      >
        <pre
          style={{
            backgroundColor: '#f5f5f5',
            padding: '16px',
            borderRadius: '4px',
            fontSize: '12px',
            maxHeight: '500px',
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all'
          }}
        >
          {selectedStack}
        </pre>
      </Modal>
    </div>
  );
};

export default LogViewer;
