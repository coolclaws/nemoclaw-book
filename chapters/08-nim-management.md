# 第 8 章 NIM 容器管理

> NIM 是 NVIDIA Inference Microservice 的缩写，但在 NemoClaw 的视角下，它更像是一个可热插拔的推理引擎。容器化封装让 GPU 资源的分配与回收变得可控。

## 8.1 NIM 镜像目录

```json
// 文件: bin/lib/nim-images.json L1-30
{
  "models": [
    {
      "name": "nvidia/nemotron-3-super-120b-a12b",
      "image": "nvcr.io/nim/nvidia/nemotron-3-super-120b-a12b:latest",
      "minGpuMemoryMB": 40960
    },
    {
      "name": "nvidia/nemotron-3-nano-30b-a3b",
      "image": "nvcr.io/nim/nvidia/nemotron-3-nano-30b-a3b:latest",
      "minGpuMemoryMB": 8192
    },
    {
      "name": "nvidia/llama-3.1-nemotron-70b-instruct",
      "image": "nvcr.io/nim/nvidia/llama-3.1-nemotron-70b-instruct:latest",
      "minGpuMemoryMB": 81920
    },
    {
      "name": "nvidia/llama-3.3-nemotron-super-49b-v1",
      "image": "nvcr.io/nim/nvidia/llama-3.3-nemotron-super-49b-v1:latest",
      "minGpuMemoryMB": 24576
    },
    {
      "name": "meta/llama-3.1-8b-instruct",
      "image": "nvcr.io/nim/meta/llama-3.1-8b-instruct:latest",
      "minGpuMemoryMB": 16384
    }
  ]
}
```

`minGpuMemoryMB` 字段是 VRAM 匹配的关键数据——系统会用 GPU 检测结果与这个值比较，过滤出能在当前硬件上运行的模型列表。

## 8.2 容器命名约定

```javascript
// 文件: bin/lib/nim.js L14-16
function containerName(sandboxName) {
  return `nemoclaw-nim-${sandboxName}`;
}
```

NIM 容器的命名遵循 `nemoclaw-nim-{沙盒名}` 的模式。这个命名约定有两个作用：

1. **命名空间隔离**：不同沙盒的 NIM 容器不会冲突
2. **可追踪性**：通过容器名就能知道它属于哪个沙盒

## 8.3 GPU 检测逻辑

GPU 检测是 NIM 管理中最复杂的部分，需要处理多种硬件场景：

```javascript
// 文件: bin/lib/nim.js L23-96
function detectGpu() {
  // 优先检测 NVIDIA GPU
  try {
    const output = runCapture(
      "nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits",
      { ignoreError: true }
    );
    if (output) {
      const lines = output.split("\n").filter((l) => l.trim());
      const perGpuMB = lines.map((l) => parseInt(l.trim(), 10)).filter((n) => !isNaN(n));
      if (perGpuMB.length > 0) {
        const totalMemoryMB = perGpuMB.reduce((a, b) => a + b, 0);
        return {
          type: "nvidia",
          count: perGpuMB.length,
          totalMemoryMB,
          perGpuMB: perGpuMB[0],
          nimCapable: true,
        };
      }
    }
  } catch {}

  // DGX Spark (GB10) 特殊处理
  try {
    const nameOutput = runCapture("nvidia-smi --query-gpu=name ...", ...);
    if (nameOutput && nameOutput.includes("GB10")) {
      // GB10 使用统一内存架构，无法直接查 VRAM
      // 改为读取系统 RAM 作为近似值
      const memLine = runCapture("free -m | awk '/Mem:/ {print $2}'", ...);
      return {
        type: "nvidia",
        spark: true,
        totalMemoryMB: parseInt(memLine, 10),
        nimCapable: true,
      };
    }
  } catch {}

  // macOS：检测 Apple Silicon 或独立显卡
  if (process.platform === "darwin") {
    const spOutput = runCapture("system_profiler SPDisplaysDataType 2>/dev/null", ...);
    // 解析 Chipset Model 和 VRAM
    // Apple GPU nimCapable = false（NIM 需要 NVIDIA GPU）
    return {
      type: "apple",
      nimCapable: false,
      // ...
    };
  }

  return null;
}
```

GPU 检测的处理优先级：
1. **NVIDIA GPU**：通过 `nvidia-smi` 直接查询 VRAM，`nimCapable: true`
2. **DGX Spark GB10**：特殊的统一内存架构，用系统 RAM 近似 VRAM
3. **Apple Silicon**：通过 `system_profiler` 检测，但 `nimCapable: false`
4. **无 GPU**：返回 `null`，使用云端推理

## 8.4 NIM 容器的启动

```javascript
// 文件: bin/lib/nim.js L113-133
function startNimContainer(sandboxName, model, port = 8000) {
  const name = containerName(sandboxName);
  const image = getImageForModel(model);

  // 停止已存在的同名容器（幂等）
  run(`docker rm -f ${name} 2>/dev/null || true`, { ignoreError: true });

  run(
    `docker run -d --gpus all -p ${port}:8000 --name ${name} --shm-size 16g ${image}`
  );
  return name;
}
```

关键参数：
- `--gpus all`：允许容器访问所有 NVIDIA GPU
- `-p ${port}:8000`：将容器内 8000 端口映射到宿主机（默认也是 8000）
- `--shm-size 16g`：增大共享内存，NIM 大模型需要较大的 `/dev/shm`

## 8.5 健康检查轮询

```javascript
// 文件: bin/lib/nim.js L135-154
function waitForNimHealth(port = 8000, timeout = 300) {
  const start = Date.now();
  const interval = 5000;
  console.log(`  Waiting for NIM health on port ${port} (timeout: ${timeout}s)...`);

  while ((Date.now() - start) / 1000 < timeout) {
    try {
      const result = runCapture(`curl -sf http://localhost:${port}/v1/models`, {
        ignoreError: true,
      });
      if (result) {
        console.log("  NIM is healthy.");
        return true;
      }
    } catch {}
    require("child_process").spawnSync("sleep", ["5"]);
  }
  console.error(`  NIM did not become healthy within ${timeout}s.`);
  return false;
}
```

健康检查通过轮询 `/v1/models` 端点实现——这是 OpenAI 兼容 API 的标准端点，NIM 完全支持这个接口。

超时设置为 300 秒（5 分钟），是因为大型 NIM 镜像首次启动需要加载大量模型权重到 GPU 显存，这个过程可能需要几分钟。

## 8.6 NIM 状态查询

```javascript
// 文件: bin/lib/nim.js L163-182
function nimStatus(sandboxName) {
  const name = containerName(sandboxName);
  try {
    const state = runCapture(
      `docker inspect --format '{{.State.Status}}' ${name} 2>/dev/null`,
      { ignoreError: true }
    );
    if (!state) return { running: false, container: name };

    let healthy = false;
    if (state === "running") {
      const health = runCapture(`curl -sf http://localhost:8000/v1/models 2>/dev/null`, ...);
      healthy = !!health;
    }
    return { running: state === "running", healthy, container: name, state };
  } catch {
    return { running: false, container: name };
  }
}
```

`nimStatus` 组合了两个信息源：
- `docker inspect` 获取容器的运行状态（`running`/`exited`/`paused` 等）
- `curl /v1/models` 验证 NIM 服务是否真正就绪

容器 `running` 但 `healthy: false` 是常见状态——容器已启动，但模型还在加载中。

## 8.7 VRAM 匹配算法

```javascript
// 文件: bin/lib/onboard.js L155-175（setupNim 内）
const models = nim.listModels().filter((m) => m.minGpuMemoryMB <= gpu.totalMemoryMB);
if (models.length === 0) {
  console.log("  No NIM models fit your GPU VRAM. Falling back to cloud API.");
} else {
  console.log("  Models that fit your GPU:");
  models.forEach((m, i) => {
    console.log(`    ${i + 1}) ${m.name} (min ${m.minGpuMemoryMB} MB)`);
  });
}
```

VRAM 匹配非常直接：过滤出 `minGpuMemoryMB <= gpu.totalMemoryMB` 的模型，按序号展示给用户选择。如果没有合适的模型，自动回退到云端 API。这个设计避免了用户因选择了超出 VRAM 的模型而导致 NIM 容器 OOM 崩溃。

## 本章小结

NIM 容器管理模块通过 `containerName` 约定实现沙盒级隔离，通过 `nim-images.json` 维护模型目录，通过 `detectGpu` 处理从 NVIDIA 数据中心 GPU 到 Apple Silicon 的多种硬件场景。健康检查轮询和 VRAM 匹配算法共同确保了 NIM 容器能够在启动后真正就绪并提供稳定的推理服务。
