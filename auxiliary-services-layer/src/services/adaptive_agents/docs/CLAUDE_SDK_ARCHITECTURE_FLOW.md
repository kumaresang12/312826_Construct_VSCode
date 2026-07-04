# Architecture Flow — Claude Agent SDK Implementation

**Framework:** Anthropic SDK (manual tool-call loop — no external agent framework)
**Branch:** `feat/RIAI-0-exp-claudesdk`
**Entry point:** `auxiliary-services-layer/src/services/adaptive_agents/templates_claude_sdk/app/agent.py.tmpl`

---

## 1. The Big Picture — What We Built

The same factory that generates LangGraph agents also generates Claude SDK agents.
You give it the same config (agent name, tools, system prompt, `"framework": "claude_sdk"`).
It produces a fully running AI agent as a Kubernetes service — same Docker packaging,
same A2A HTTP API, same deploy pipeline.

The only thing that changes is **what powers the agent's brain inside the pod**.

```mermaid
flowchart LR
    DEV["👨‍💻 Developer\nProvides agent config\nname · tools · prompt\nframework: claude_sdk"]

    subgraph FACTORY["Agent Factory  (ASL)"]
        CREATE["① Create\nOverlay Claude SDK templates\non top of base templates"]
        BUILD["② Build\nDocker image\n(anthropic>=0.47.0\nnot langchain/langgraph)"]
        DEPLOY["③ Deploy\nKubernetes pod\n+ LiteLLM registration"]
    end

    subgraph OUTPUT["What Gets Produced"]
        POD["Running Agent Pod\nPort 8000\nA2A HTTP API"]
    end

    subgraph BRAIN["Inside Every Agent Pod"]
        LOOP["Manual Loop\nin agent.py\n(the brain — we own it)"]
        LITELLM["LiteLLM\n(the door —\nroutes to Claude on Bedrock)"]
        TOOLS["Your Tools\n(the hands —\nTOOL_MAP dict dispatch)"]
    end

    DEV --> CREATE --> BUILD --> DEPLOY --> POD
    POD --> LOOP
    LOOP --> LITELLM
    LOOP --> TOOLS

    style FACTORY fill:#e8f4fd,stroke:#2196F3
    style OUTPUT fill:#e8fde8,stroke:#4CAF50
    style BRAIN fill:#fff3e0,stroke:#e65100
```

---

## 2. Claude SDK Internal Loop Architecture

This is what happens **inside `agent.py`** when the agent processes a request.
Unlike LangGraph — where the framework owns the loop — here our generated code
owns every step.

### 2.1 The Loop Structure

```mermaid
flowchart TD
    START(["▶ START\nUser message arrives\n+ conversation history loaded"])

    APPEND_USER["Append user message to history\nhistory.append({'role': 'user', 'content': query})"]

    YIELD_PROCESSING["Yield 'Processing...'\nA2A status update sent to caller\nbefore first LLM call"]

    CALL_API["🧠  messages.create()  — our code\n\nasyncio.to_thread(\n  client.messages.create,\n  model=self._model,\n  system=RUNTIME_INSTRUCTION,\n  messages=history,\n  tools=TOOL_SCHEMAS\n)\n\nLiteLLM /v1/messages → Bedrock Claude"]

    APPEND_ASSISTANT["Append assistant turn to history\nhistory.append({'role': 'assistant', 'content': response.content})"]

    CHECK_STOP{"stop_reason?"}

    END_TURN["Extract final text\nfrom response.content blocks\n(type == 'text')"]

    CLASSIFY["_classify(text)\nIs the answer complete?\nOr does the agent need\nmore info from the user?"]

    EXEC_TOOLS["🔧  _execute_tool()  — our code\n\nFor each tool_use block:\n  fn = TOOL_MAP[block.name]\n  result = fn(**block.input)\n  → always converted to str"]

    APPEND_RESULTS["Append tool_result blocks\nhistory.append({'role': 'user',\n  'content': [tool_result, ...]})\nLoop back to messages.create()"]

    LIMIT(["⚠ MAX_TOOL_CALL_ROUNDS\nexceeded\nReturn timeout message"])

    YIELD_RESULT(["⏹ END\nYield final A2A result\ncompleted / input_required / error"])

    START --> APPEND_USER --> YIELD_PROCESSING --> CALL_API
    CALL_API --> APPEND_ASSISTANT --> CHECK_STOP
    CHECK_STOP -->|"end_turn"| END_TURN --> CLASSIFY --> YIELD_RESULT
    CHECK_STOP -->|"tool_use"| EXEC_TOOLS --> APPEND_RESULTS --> CALL_API
    CHECK_STOP -->|"max_tokens\nor other"| END_TURN
    APPEND_RESULTS -->|"round limit\nreached"| LIMIT

    style START fill:#d4edda,stroke:#28a745
    style YIELD_RESULT fill:#d4edda,stroke:#28a745
    style LIMIT fill:#f8d7da,stroke:#dc3545
    style CHECK_STOP fill:#fff3cd,stroke:#ffc107
    style CALL_API fill:#cce5ff,stroke:#004085
    style EXEC_TOOLS fill:#f8d7da,stroke:#721c24
    style APPEND_USER fill:#e2e3e5,stroke:#383d41
    style APPEND_ASSISTANT fill:#e2e3e5,stroke:#383d41
    style APPEND_RESULTS fill:#e2e3e5,stroke:#383d41
```

### 2.2 What Happens to the Messages List Each Round

Every iteration of the loop appends to the same history list.
Here is how it grows for a word-length question:

```mermaid
sequenceDiagram
    participant H as history<br/>(Python list)
    participant L as Manual Loop<br/>(agent.py)
    participant LIT as LiteLLM<br/>/v1/messages
    participant B as Bedrock<br/>Claude Sonnet 4
    participant T as get_word_length()<br/>(tools.py)

    Note over H: history = [<br/>  {role: user, content: "How many chars in 'construct'?"}<br/>]

    H->>L: Pass history list

    L->>LIT: POST /v1/messages<br/>(model, system, messages, tools)
    LIT->>B: Forward Anthropic-format request
    B-->>LIT: stop_reason=tool_use<br/>content=[tool_use block: get_word_length('construct')]
    LIT-->>L: Response with tool_use block

    L->>H: Append assistant turn<br/>{role: assistant, content: [tool_use block]}

    Note over H: history = [...,<br/>  {role: assistant, content: [tool_use{get_word_length}]}<br/>]

    L->>T: TOOL_MAP['get_word_length'](word='construct')
    T-->>L: 9 → str() → "9"

    L->>H: Append tool result<br/>{role: user, content: [tool_result{id, "9"}]}

    Note over H: history = [...,<br/>  {role: user, content: [tool_result("9")]}<br/>]

    L->>LIT: POST /v1/messages (updated history)
    LIT->>B: Forward with tool result
    B-->>LIT: stop_reason=end_turn<br/>content=[text: "The word 'construct' has 9 characters."]
    LIT-->>L: Final response

    L->>H: Append final assistant turn

    Note over H: Full history saved back<br/>to self._history[context_id] ✓
```

---

## 3. Full System Architecture — How All Layers Connect

```mermaid
graph TB

    subgraph USER_LAYER["① Caller"]
        USER["User or another Agent\nSends a message over HTTP\nusing the A2A standard"]
    end

    subgraph HTTP_LAYER["② HTTP Layer  —  __main__.py"]
        HTTP["FastAPI Server\nPort 8000"]
        HEALTH["GET /health\nIs the agent alive?\nAre env vars set?"]
        CARD["GET /.well-known/agent-card.json\nWhat can this agent do?\n(skills, input/output modes)"]
        RPC["POST /\nA2A JSON-RPC\nReceive task · return result"]
        HTTP --- HEALTH
        HTTP --- CARD
        HTTP --- RPC
    end

    subgraph EXEC_LAYER["③ Task Manager  —  agent_executor.py"]
        EXEC["ClaudeSDKA2AAgentExecutor\nManages the task lifecycle\nSUBMITTED → WORKING → COMPLETED\nor FAILED or INPUT_REQUIRED"]
        ERR["Error Handler\nAuthenticationError → FAILED\nRateLimitError → FAILED\nTimeoutError → FAILED\nAnything else → InternalError"]
        EXEC --- ERR
    end

    subgraph AGENT_LAYER["④ Agent Logic  —  agent.py  (we own this loop)"]
        HIST["_get_history(context_id)\nLoad previous messages\nfor this conversation\nPlain Python dict — in-memory"]
        STREAM["stream(query, context_id)\nManual for-loop:\nfor _ in range(MAX_TOOL_CALL_ROUNDS):\n  call API → check stop_reason\n  → execute tools or return"]
        CLASSIFY["_classify(text)\nIs the answer complete?\nOr does the agent need\nmore info from the user?"]
        EXECUTE["_execute_tool(name, input)\nLookup fn in TOOL_MAP\nCall fn(**input)\nReturn str(result)"]
        HIST --- STREAM
        STREAM --- CLASSIFY
        STREAM --- EXECUTE
    end

    subgraph SDK_LAYER["⑤ Anthropic SDK  —  anthropic.Anthropic"]
        SDK["client.messages.create()\nSynchronous call wrapped in\nasyncio.to_thread()\nSpeaks /v1/messages format"]
    end

    subgraph MODEL_LAYER["⑥ LiteLLM  —  base_url override"]
        LIT["IH LiteLLM Proxy\nhttp://host.docker.internal:4000\nReceives /v1/messages\nPasses through to Bedrock\nModel: bedrock-sonnet-4"]
    end

    subgraph PROVIDER_LAYER["⑦ LLM Provider"]
        P1["AWS Bedrock\nClaude Sonnet 4\n(us.anthropic.claude-sonnet-4-20250514-v1:0)"]
    end

    subgraph TOOLS_LAYER["Your Code  —  tools.py"]
        SCHEMA["TOOL_SCHEMAS\nAnthropic JSON schema list\nPassed to messages.create(tools=...)"]
        MAP["TOOL_MAP\ndict[str, Callable]\nDispatched by _execute_tool()"]
    end

    USER --> HTTP_LAYER
    RPC --> EXEC_LAYER
    EXEC_LAYER --> AGENT_LAYER
    AGENT_LAYER --> SDK_LAYER
    SDK_LAYER --> MODEL_LAYER
    MODEL_LAYER --> PROVIDER_LAYER
    AGENT_LAYER --> TOOLS_LAYER

    style USER_LAYER fill:#e8f4fd,stroke:#2196F3
    style HTTP_LAYER fill:#fce4ec,stroke:#e91e63
    style EXEC_LAYER fill:#e8f5e9,stroke:#4caf50
    style AGENT_LAYER fill:#fff3e0,stroke:#e65100,stroke-width:3px
    style SDK_LAYER fill:#e3f2fd,stroke:#1565c0
    style MODEL_LAYER fill:#fff8e1,stroke:#f9a825
    style PROVIDER_LAYER fill:#f3e5f5,stroke:#7b1fa2
    style TOOLS_LAYER fill:#fbe9e7,stroke:#bf360c
```

**Reading the diagram top to bottom:**
- The **caller** never knows what framework powers the agent — it only speaks A2A HTTP
- **Layers ① – ④** are code our factory generates for every agent
- **Layer ④** (orange) is the core difference — **we own the loop**, not a framework
- **Layer ⑤** is the Anthropic SDK — a thin HTTP client to `/v1/messages`
- **Layer ⑥** is LiteLLM — acting as a door (passthrough), not a translator
- **Layer ⑦** is AWS Bedrock — the only supported provider in this track

---

## 4. End-to-End Request Flow — Process Diagram

```mermaid
flowchart TD
    A(["User sends:\n'How many characters are in construct?'"])

    B["FastAPI receives POST /\nValidates: task_id · context_id · message present"]

    C["AgentExecutor creates Task\nState = SUBMITTED"]

    D["start_work() called\nState = WORKING\nCaller notified: 'Processing...'"]

    E["agent.stream() called\nLoads conversation history for context_id\nAppends user message to history list"]

    F["asyncio.to_thread(\n  client.messages.create,\n  model, system, messages, tools\n)\nPOST to LiteLLM /v1/messages"]

    G{"stop_reason?"}

    H["Execute tool(s)\nTOOL_MAP['get_word_length'](word='construct')\n→ 9 → str() → '9'\nAppend tool_result to history"]

    I["Call messages.create() again\nwith updated history"]

    J["LLM gives final answer\n'The word construct has 9 characters.'"]

    K["History saved back to\nself._history[context_id]"]

    L["_classify() checks the text\nDoes it contain a question back to user?"]

    M{"Classification\nresult?"}

    N["State = COMPLETED\nAnswer returned to caller"]

    O["State = INPUT_REQUIRED\nQuestion returned to caller"]

    P["State = FAILED\nError message returned"]

    Q["MAX_TOOL_CALL_ROUNDS exceeded\nReturn timeout message"]

    A --> B --> C --> D --> E --> F --> G
    G -->|"tool_use"| H --> I --> G
    G -->|"end_turn"| J --> K --> L --> M
    G -->|"loop limit"| Q
    M -->|"completed"| N
    M -->|"input_required"| O
    M -->|"error / empty"| P

    style A fill:#d4edda,stroke:#28a745
    style N fill:#d4edda,stroke:#28a745
    style O fill:#fff3cd,stroke:#ffc107
    style P fill:#f8d7da,stroke:#dc3545
    style Q fill:#f8d7da,stroke:#dc3545
    style G fill:#cce5ff,stroke:#004085
    style M fill:#cce5ff,stroke:#004085
```

---

## 5. Tool Binding — How a Tool Goes From Your Code to the LLM

```mermaid
flowchart LR
    subgraph DEV["Developer writes (tools.py)"]
        FUNC["def get_word_length(word: str) -> Any:\n    'Return the number of characters in a word.'\n    raise NotImplementedError('Implement me')"]
    end

    subgraph BUILDER["builder.py generates two exports"]
        SCHEMA["TOOL_SCHEMAS = [\n  {\n    name: 'get_word_length',\n    description: '...',\n    input_schema: {\n      type: object,\n      properties: { word: { type: string } },\n      required: [word]\n    }\n  }\n]"]
        MAP["TOOL_MAP = {\n  'get_word_length': get_word_length\n}"]
    end

    subgraph LLM_SEES["LLM receives with every request"]
        PROMPT["System prompt\n+ conversation history\n+ TOOL_SCHEMAS passed to messages.create(tools=...)"]
    end

    subgraph LLM_DECIDES["LLM decides to use it"]
        CALL["Responds with stop_reason=tool_use\ncontent=[ToolUseBlock(\n  name='get_word_length',\n  input={'word': 'construct'}\n)]"]
    end

    subgraph AGENT_EXEC["agent.py _execute_tool()"]
        RUN["fn = TOOL_MAP['get_word_length']\nresult = fn(word='construct')  → 9\nreturn str(result)  → '9'\nAppend tool_result to history"]
    end

    FUNC -->|"build_tools_content_claude_sdk()"| SCHEMA
    FUNC -->|"build_tools_content_claude_sdk()"| MAP
    SCHEMA -->|"messages.create(tools=TOOL_SCHEMAS)"| PROMPT
    PROMPT --> LLM_DECIDES
    LLM_DECIDES -->|"block.name + block.input"| AGENT_EXEC
    AGENT_EXEC -->|"Result appended to history\nmessages.create() called again"| PROMPT

    style DEV fill:#fbe9e7,stroke:#bf360c
    style BUILDER fill:#fff3e0,stroke:#e65100
    style AGENT_EXEC fill:#fff3e0,stroke:#e65100
    style LLM_SEES fill:#f3e5f5,stroke:#7b1fa2
    style LLM_DECIDES fill:#f3e5f5,stroke:#7b1fa2
```

**Key difference from LangGraph:** LangGraph auto-generates JSON schemas from `@tool` decorated functions. Here, `builder.py` generates `TOOL_SCHEMAS` (raw Anthropic JSON dicts) and `TOOL_MAP` (dispatch dict) at agent creation time. The agent uses both every time it processes a request.

---

## 6. Model Integration — How LiteLLM Connects to the Anthropic SDK

```mermaid
flowchart LR
    subgraph CODE["agent.py — one client, one base_url"]
        OBJ["self._client = anthropic.Anthropic(\n    base_url=LLM_API_BASE,\n    api_key=LLM_API_KEY\n)\n# LLM_API_BASE = http://host.docker.internal:4000\n# LLM_API_KEY  = sk-12345"]
    end

    subgraph LITELLM["LiteLLM receives /v1/messages"]
        PASS["Reads model name: bedrock-sonnet-4\nLooks up model in config.yaml\nForwards to AWS Bedrock\n\nNo format translation —\nAnthropic → Bedrock is native"]
    end

    subgraph PROVIDER["AWS Bedrock"]
        P1["Claude Sonnet 4\nus.anthropic.claude-sonnet-4-20250514-v1:0\nAWS region: us-east-1"]
    end

    OBJ -->|"POST /v1/messages\n(Anthropic wire format)"| LITELLM
    LITELLM --> PROVIDER

    style CODE fill:#ede7f6,stroke:#673ab7
    style LITELLM fill:#fff8e1,stroke:#f9a825
    style PROVIDER fill:#f3e5f5,stroke:#7b1fa2
```

**LiteLLM acts as a door, not a translator.** The Anthropic SDK speaks `/v1/messages`.
LiteLLM exposes `/v1/messages` and forwards it to Bedrock, which natively accepts
the Anthropic wire format. No OpenAI format conversion is involved.

| Setting | Value | Where set |
|---------|-------|-----------|
| `LLM_API_BASE` | `http://host.docker.internal:4000` | Agent `.env` (set at create time) |
| `LLM_API_KEY` | `sk-12345` | Agent `.env` (IH LiteLLM master key) |
| `LLM_MODEL` | `bedrock-sonnet-4` | Agent `.env` (registered in IH `config.yaml`) |

**To switch to a different Claude model:** register a new model alias in IH `config.yaml`
and update `LLM_MODEL` — no code changes required.

---

## 7. Why `tool_runner()` Was Not Used

During development a spike test was run to evaluate `client.beta.messages.tool_runner()` —
Anthropic's beta helper that automates the tool-call loop (equivalent to LangGraph's
`create_react_agent`).

```mermaid
flowchart TD
    Q["Spike question:\nDoes tool_runner() work\nthrough LiteLLM's /v1/messages?"]

    T1["Test 1: tool_runner attribute exists ✅"]
    T2["Test 2: tool_runner() callable, returns BetaToolRunner ✅"]
    T3["Test 3: @beta_tool function IS called correctly ✅\nget_word_length('construct') → 9"]
    T4["Test 4: Result sent back to LiteLLM ❌\n400 Bad Request\ntool_result.content: Found a number,\nbut content must be a string or list"]

    CONCLUSION["Conclusion:\ntool_runner() auto-dispatches correctly\nBUT sends raw Python return value (int 9)\nLiteLLM + Bedrock require string content\nOur manual loop str() converts — tool_runner does not"]

    DECISION["Decision:\nKeep manual loop\nOur str(result) conversion is the correct fix\nNot a limitation to solve later —\nit is the right behaviour for this stack"]

    Q --> T1 --> T2 --> T3 --> T4 --> CONCLUSION --> DECISION

    style T1 fill:#d4edda,stroke:#28a745
    style T2 fill:#d4edda,stroke:#28a745
    style T3 fill:#d4edda,stroke:#28a745
    style T4 fill:#f8d7da,stroke:#dc3545
    style CONCLUSION fill:#fff3cd,stroke:#ffc107
    style DECISION fill:#e3f2fd,stroke:#1565c0
```

---

## 8. History / State — What the Messages List Looks Like

```mermaid
flowchart TD
    subgraph STATE["self._history[context_id]  —  the agent's working memory"]
        M1["[0]  role: user\ncontent: 'How many characters are in construct?'\n\nAdded by: agent.py before first messages.create()"]
        M2["[1]  role: assistant\ncontent: [ToolUseBlock(name='get_word_length', input={word: construct})]\n\nAdded by: agent.py after Round 1 response (stop_reason=tool_use)"]
        M3["[2]  role: user\ncontent: [tool_result{tool_use_id, content='9'}]\n\nAdded by: agent.py _execute_tool() result (str-converted)"]
        M4["[3]  role: assistant\ncontent: [TextBlock('The word construct has 9 characters.')]\n\nAdded by: agent.py after Round 2 response (stop_reason=end_turn)"]
    end

    M1 --> M2 --> M3 --> M4

    NOTE["After stream() returns:\nFull history saved back to\nself._history[context_id]\nNext message in the same conversation\nrememberes everything above.\n\nHistory is in-memory only —\nlost on container restart."]

    STATE --> NOTE

    style M1 fill:#cce5ff,stroke:#004085
    style M2 fill:#d1ecf1,stroke:#0c5460
    style M3 fill:#fff3cd,stroke:#856404
    style M4 fill:#d4edda,stroke:#155724
    style NOTE fill:#f8d7da,stroke:#721c24
```

**Key difference from LangGraph:** LangGraph uses typed `HumanMessage` / `AIMessage` / `ToolMessage`
objects managed by `MessagesState`. Here, history is plain Python dicts
(`{"role": "user", "content": ...}`) stored in a plain `dict[str, list]`. No
framework types, no serialisation layer.

---

## 9. Summary Table — What Each Layer Is Responsible For

| Layer | File | Responsibility | Who writes it |
|-------|------|---------------|---------------|
| HTTP + A2A | `__main__.py` | Receives HTTP requests, serves AgentCard and health endpoint | Generated by factory |
| Task Lifecycle | `agent_executor.py` | Tracks task state, catches AuthenticationError / RateLimitError / TimeoutError | Generated by factory |
| **Agent Loop** | **`agent.py`** | **Owns the full Think → Act cycle — manual for-loop, tool dispatch, history management** | **Generated by factory** |
| Tool Schemas | `tools.py` → `TOOL_SCHEMAS` | Anthropic JSON schema dicts passed to `messages.create(tools=...)` | Generated by factory (builder.py) |
| Tool Dispatch | `tools.py` → `TOOL_MAP` | `dict[str, Callable]` — maps tool name to Python function | Generated by factory (builder.py) |
| Anthropic SDK | `anthropic` library | Sends `/v1/messages` HTTP requests, parses responses into typed objects | Anthropic SDK |
| LiteLLM Gateway | IH LiteLLM proxy | Receives `/v1/messages`, routes to Bedrock — passthrough, not translator | Integration Hub |
| LLM Provider | AWS Bedrock | Generates text, decides whether to call tools | AWS |
| Tools | `tools.py` (function bodies) | Implements the actual business logic | **You write this** |

---

## 10. Code Location Reference

| What | Where |
|------|-------|
| Claude SDK agent (template) | `templates_claude_sdk/app/agent.py.tmpl` |
| Task lifecycle (template) | `templates_claude_sdk/app/agent_executor.py.tmpl` |
| FastAPI server (template) | `templates_claude_sdk/app/__main__.py.tmpl` |
| Tool schema + map generator | `builder.py — build_tools_content_claude_sdk()` |
| Template overlay logic | `builder.py — render_agent() and render_agent_to_memory()` |
| Claude SDK dependencies | `builder.py — CLAUDE_SDK_AGENT_DEPENDENCIES` |
| Spike test (tool_runner) | `spike_tool_runner.py` (repo root) |
| ADR | `docs/ADR-002-claude-sdk-as-agent-framework.md` |
| Worked examples (WE4–WE6) | `PIPELINE.md` |
