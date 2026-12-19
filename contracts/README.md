# F01 共享契约

从仓库根目录运行校验。Python 3.11+ 标准库即可，无需启动服务。

```sh
python3 contracts/validate.py
python3 contracts/validate.py StepTrace contracts/fixtures/StepTrace.simulated.json
python3 evals/run.py --feature F01 --runs 3
```

第一条命令核对 [技术规格](../docs/spec.md) 中的 StepTrace 示例、OpenUI Props 表、五种 SSE 载荷和错误码，然后要求全部正例通过、全部反例被 Schema 拒绝。第二条命令也可替换为自己的契约名和 JSON 文件，失败时退出码为 1。

| 契约 | 离线数据 | 用途 |
| --- | --- | --- |
| [StepTrace](schemas/StepTrace.schema.json) | [真实模式](fixtures/StepTrace.json) · [模拟模式](fixtures/StepTrace.simulated.json) | StepExecutionPlayer 回放 |
| [ArchitectureMap](schemas/ArchitectureMap.schema.json) | [骨架地图](fixtures/ArchitectureMap.json) | 节点、掌握度与有向边 |
| [MentalModelCard](schemas/MentalModelCard.schema.json) | [心智模型](fixtures/MentalModelCard.json) | 15–50 行伪代码与源码行映射 |
| [DualRepoDiff](schemas/DualRepoDiff.schema.json) | [双仓差异](fixtures/DualRepoDiff.json) | 参考仓与工作仓的模块对照 |
| [PatchProposal](schemas/PatchProposal.schema.json) | [待确认补丁](fixtures/PatchProposal.json) | PatchConfirmCard 预览 |
| [LearningMemory](schemas/LearningMemory.schema.json) | [单节点记忆](fixtures/LearningMemory.json) | LearningMemoryCard 或列表中的一项 |
| [OpenUIStreamEvents](schemas/OpenUIStreamEvents.schema.json) | [成功流](fixtures/OpenUIStreamEvents.json) · [错误流](fixtures/OpenUIStreamEvents.error.json) | 依次回放 `{event, data}` 帧 |

[反例目录](fixtures/invalid/) 按契约名各放一份可解析的 JSON。文件中的仓库、执行记录与确认令牌都是离线示例。模拟补丁倒计时可把测试时钟设为 `2026-12-19T17:00:00+08:00`，令牌仅用于展示。

## 直接读取

```python
import json
from pathlib import Path

trace = json.loads(Path("contracts/fixtures/StepTrace.json").read_text(encoding="utf-8"))
```

在开启 `resolveJsonModule` 的 `frontend/src/mocks/` 中，可直接导入 JSON。每个 `data` 已经是对象，写入 SSE 时序列化一次。

```ts
import frames from "../../../contracts/fixtures/OpenUIStreamEvents.json"

const chunks = frames.map(({ event, data }) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
)
```

七份 Schema 均为独立的 JSON Schema Draft 7 文件。`validate.py` 仅实现这些文件用到的关键字，遇到不支持的关键字会报错。脚本另外核对步进与 Mock 的引用、地图边端点、行号映射、双仓 ID、SSE 顺序及首尾一致性。服务端仍负责路径权限、令牌有效性和 OpenUI 动作安全校验。
