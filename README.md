# 已发字幕的逆向归因与可用局部补丁

fixtures/program.txt 是交接的源文本。fixtures/scenario.json 保存编制条件、目标和演练记录。所有媒体内容、人物编号及播出端均为本地合成资料。

## 资料约定

source 和数据用 UTF-8 保存,编辑 span 采用 JavaScript UTF-16 偏移,左闭右开。版块实例以 id 区分,shown 是实际版本。

## 坐标合同

- 源偏移:program.txt 的 UTF-16 偏移,诊断与来源区间都用它。
- 屏端位置:shown 文本的 UTF-16 偏移(编辑 span),与显示"列"(按占宽计算的单元格)是两种坐标。`src/text.mjs` 提供显式互转;中文与 emoji 占两列,列落在宽字符内部会报错,不允许把 📰 这类代理对拆成错误修改。
- 图层:接收端可能在模板输出之外叠加自己的内容(如台标前缀)。对齐后多出的屏端区间标为 layer;横跨图层边界的标改被拦下,不拆成对生成文字的修改。

## 模板语言

```
let place = "东门"                     // 常量
phrase lead for phone = "快讯 "        // 公共短语,for 之后是明示适用范围(视图)
block tag(c) {                         // 版块,c 是局部参数(实参为场景实例)
  if c.urgent then lead() + quote(place) + c.place else quote(place) + c.place
}
emit tag(Field) to studio              // 签发一路输出
emit tag(Web) to phone when place == "东门"   // when 条件不成立则跳过
```

`quote(x)` 是格式化引号。编译诊断带源 span,能指回常量、调用实参或条件产生的位置。

## 工具用法

```
node newsroom.mjs compile [dir]                  编译,列出诊断与每段输出的来源
node newsroom.mjs explain <view> <start> <end>   屏端区间连回源声明和实参
node newsroom.mjs reverse [dir]                  场景标改的逆向归因与影响面
node newsroom.mjs plan [dir] [--approve=item-0]  出补丁计划
node newsroom.mjs send [dir]                     在合成接收端演练发送,打印回执
node newsroom.mjs audit [dir]                    对照实际回执,查出真正生效的更正
```

- 逆向归因:同一屏端文字若来自多个输入拼合,列出每条候选路线;`keepsOthers` 表示只动本路输出,拼合区间无法唯一撤回,需人工指定路线。
- 影响面:改公共常量/短语会列出受影响的独立栏目;未经 `--approve` 核准,不把每个调用同时改掉。
- 补丁:按接收端能力出局部 span 补丁(partial)或整组替换(group);base 必须与接收端真实持有的版本一致,过时的补丁会被拒收,不静默套到已显示的别处。
- 疑点项(跨图层、拆字符、基线过期、未覆盖实际字幕)只拦自己,不影响其它独立批准项发送。

## 读取资料

使用 Node.js 24.22.2 和 JavaScript ESM,依赖为 Node.js 标准库。在根目录执行 `node --test` 核对和读取交换资料。运行 `node bundle.mjs` 查看源字节数和场景字段,或传入另一份同结构目录。manifest.json 保存源文本及场景文件的 SHA-256。
