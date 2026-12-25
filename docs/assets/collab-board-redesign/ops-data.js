// 运维看板的示例数据。结构照平台的 sampleSchema（packages/core/resources/schemas.ts），字段名一致，
// 这样过滤逻辑能直接对着真实结构写，落地时换接口返回值即可。
//
// 哪些是真实的、哪些是示意：
//   - cad-algorithm-optimize-01、d4-ai-multiagent-01、d4-cad-ai-agent-07、d4-cad-ai-agent-08 四台，
//     名称、CPU、负载、内存、磁盘、失败的服务，都是 2026-12-09 10:27 从线上采样读到的真实值。
//     磁盘只保留了真实挂载点，docker overlay 的已去掉；服务只保留了失败的，active 的没列。
//     地址和账号不写。
//   - dev-gpu-box-01、edge-relay-02 两台是示意，用来展示异常态：一台资源到了危险线，一台采样连不上。
//   - 采样时间统一写成原型固定的「现在」，和页头的同步状态对齐。

// 原型固定的「现在」，和流水线看板一致。
const OPS_NOW = "2026-12-09T18:30:00+08:00";

const GB = 1024 ** 3;
const mem = (usedGb, totalGb) => ({ total_bytes: totalGb * GB, used_bytes: usedGb * GB });
const disk = (mount, usedGb, totalGb) => ({ mount, total_bytes: totalGb * GB, used_bytes: usedGb * GB });
const svc = (name, state, health = "unknown") => ({ name, state, health, sampled_at: OPS_NOW });

// 业务服务白名单：这些失败了才算「需要关注」。系统服务失败折叠起来，默认不展开。
const OPS_BUSINESS_SERVICES = ["docker", "containerd", "nginx", "postgresql", "redis", "multica", "vgk", "node", "pm2", "gitea", "gitlab"];

const OPS_SERVERS = [
  {
    id: "s1", name: "cad-algorithm-optimize-01", relay: true,
    sample: { status: "available", sampled_at: OPS_NOW, last_success_at: OPS_NOW,
      cpu_percent: 6.1, load_average: { one: 1.84, five: 1.24, fifteen: 1.13 }, memory: mem(25.6, 122),
      storage: [disk("/", 14, 100), disk("/data", 43, 500)],
      services: [svc("docker.service", "active"), svc("containerd.service", "active"), svc("nginx.service", "active"), svc("postgresql.service", "active"), svc("redis-server.service", "active")],
      ports: Array.from({ length: 6 }, (_, i) => ({ port: 8000 + i, protocol: "tcp", address: "0.0.0.0" })), cores: 32, gpu: { used: 2, total: 4, memory_percent: 61 } },
  },
  {
    id: "s2", name: "d4-ai-multiagent-01", relay: true,
    sample: { status: "available", sampled_at: OPS_NOW, last_success_at: OPS_NOW,
      cpu_percent: 0.25, load_average: { one: 0.12, five: 0.22, fifteen: 0.26 }, memory: mem(25.6, 122),
      storage: [disk("/", 10, 100), disk("/data", 50, 500)],
      services: [svc("docker.service", "active"), svc("containerd.service", "active"), svc("cloud-init.service", "failed", "unhealthy"), svc("cloud-init-local.service", "failed", "unhealthy"), svc("cloud-config.service", "failed", "unhealthy"), svc("cloud-final.service", "failed", "unhealthy")],
      ports: Array.from({ length: 4 }, (_, i) => ({ port: 9000 + i, protocol: "tcp", address: "0.0.0.0" })), cores: 32, gpu: { used: 0, total: 2, memory_percent: 4 } },
  },
  {
    id: "s3", name: "d4-cad-ai-agent-07", relay: true,
    sample: { status: "available", sampled_at: OPS_NOW, last_success_at: OPS_NOW,
      cpu_percent: 0.25, load_average: { one: 2.4, five: 7.26, fifteen: 6.76 }, memory: mem(11, 122),
      storage: [disk("/", 72, 100), disk("/data", 10, 500)],
      services: [svc("docker.service", "active"), svc("containerd.service", "active"), svc("nginx.service", "active"), svc("postgresql.service", "active"), svc("multica-relay-nginx.service", "active"), svc("redis-server.service", "failed", "unhealthy"), svc("cloud-init.service", "failed", "unhealthy"), svc("cloud-init-local.service", "failed", "unhealthy"), svc("cloud-config.service", "failed", "unhealthy"), svc("cloud-final.service", "failed", "unhealthy"), svc("console-setup.service", "failed", "unhealthy")],
      ports: Array.from({ length: 8 }, (_, i) => ({ port: 3000 + i, protocol: "tcp", address: "0.0.0.0" })), cores: 32, gpu: { used: 2, total: 2, memory_percent: 88 } },
  },
  {
    id: "s4", name: "d4-cad-ai-agent-08", relay: true,
    sample: { status: "available", sampled_at: OPS_NOW, last_success_at: OPS_NOW,
      cpu_percent: 1.1, load_average: { one: 0.16, five: 0.53, fifteen: 6.49 }, memory: mem(7.3, 122),
      storage: [disk("/", 6, 100), disk("/data", 5, 500)],
      services: [svc("docker.service", "active"), svc("containerd.service", "active"), svc("zabbix-agent.service", "active"), svc("cloud-init.service", "failed", "unhealthy"), svc("cloud-init-local.service", "failed", "unhealthy"), svc("cloud-config.service", "failed", "unhealthy"), svc("cloud-final.service", "failed", "unhealthy")],
      ports: Array.from({ length: 3 }, (_, i) => ({ port: 5000 + i, protocol: "tcp", address: "0.0.0.0" })), cores: 32, gpu: { used: 0, total: 2, memory_percent: 2 } },
  },
  // ---- 以下两台是示意，用来展示异常态 ----
  {
    id: "s5", name: "dev-gpu-box-01", relay: false,
    sample: { status: "available", sampled_at: OPS_NOW, last_success_at: OPS_NOW,
      cpu_percent: 93.4, load_average: { one: 29.1, five: 24.8, fifteen: 18.2 }, memory: mem(115, 122),
      storage: [disk("/", 61, 200), disk("/data", 186, 200), disk("/models", 420, 500)],
      services: [svc("docker.service", "active"), svc("nvidia-persistenced.service", "active"), svc("vllm.service", "active"), svc("cloud-init.service", "failed", "unhealthy")],
      ports: Array.from({ length: 5 }, (_, i) => ({ port: 8000 + i, protocol: "tcp", address: "0.0.0.0" })), cores: 64, gpu: { used: 4, total: 4, memory_percent: 97 } },
  },
  {
    id: "s6", name: "edge-relay-02", relay: true,
    sample: { status: "stale", sampled_at: OPS_NOW, last_success_at: "2026-12-09T17:48:00+08:00", reason: "connection_refused",
      cpu_percent: 12.8, load_average: { one: 0.9, five: 1.1, fifteen: 0.8 }, memory: mem(30, 64),
      storage: [disk("/", 44, 100)], services: [], ports: [] },
  },
];

window.OPS_DATA = { OPS_NOW, OPS_SERVERS, OPS_BUSINESS_SERVICES };
