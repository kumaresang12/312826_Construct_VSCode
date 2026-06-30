# Architecture Flow — LangGraph Implementation

**Framework:** LangGraph (via `langgraph.prebuilt.create_react_agent`)
**Branch:** `feat/RIAI-7483-Audit-Trail`
**Entry point:** `auxiliary-services-layer/src/services/adaptive_agents/templates/app/agent.py.tmpl`

---

## 1. The Big Picture — What We Built

We did not build a single agent. We built a **factory that generates agents**.

You give it a config (agent name, tools, system prompt). It produces a fully
running AI agent as a Kubernetes service — packaged in Docker, registered with
LiteLLM, and reachable over the A2A standard HTTP API.

Every generated agent uses **LangGraph** as its brain.

```mermaid
flowchart LR
    DEV["👨‍💻 Developer\nProvides agent config\nname · tools · prompt"]

    subgraph FACTORY["Agent Factory  (ASL)"]
        CREATE["① Create\nRender template files\nfrom config"]
        BUILD["② Build\nDocker image"]
        DEPLOY["③ Deploy\nKubernetes pod\n+ LiteLLM registration"]
    end

    subgraph OUTPUT["What Gets Produced"]
        POD["Running Agent Pod\nPort 8000\nA2A HTTP API"]
    end

    subgraph BRAIN["Inside Every Agent Pod"]
        LG["LangGraph\nReAct Graph\n(the brain)"]
        LITELLM["LiteLLM\n(the voice —\nroutes to any LLM)"]
        TOOLS["Your Tools\n(the hands —\ncall APIs, databases)"]
    end

    DEV --> CREATE --> BUILD --> DEPLOY --> POD
    POD --> LG
    LG --> LITELLM
    LG --> TOOLS

    style FACTORY fill:#e8f4fd,stroke:#2196F3
    style OUTPUT fill:#e8fde8,stroke:#4CAF50
    style BRAIN fill:#fef9e7,stroke:#F39C12
```

---

## 2. LangGraph Internal Graph Architecture

This is what happens **inside LangGraph** when the agent processes a request.
LangGraph represents the agent as a graph of nodes (steps) and edges (decisions).

### 2.1 The Graph Structure

```mermaid
flowchart TD
    START(["▶ START\nInput arrives:\nfull conversation history\n+ new user message"])

    INJECT["Inject System Prompt\n\nLangGraph automatically prepends\nthe system prompt to the\nmessages list before the\nfirst LLM call.\n\nSource: prompt= arg in create_react_agent"]

    CALL_MODEL["🧠  call_model  NODE\n\nSends the full messages list\nto the LLM via ChatLiteLLM\n→ LiteLLM routes to provider\n\nLLM responds with one of:\n• A final answer  (plain text)\n• A tool request  (tool_calls field)"]

    DECISION{"should_continue?\n\nCONDITIONAL EDGE\n\nDoes the last AIMessage\ncontain tool_calls?"}

    TOOLS_NODE["🔧  tools  NODE\n\nFor each tool call in the response:\n1. Find the matching @tool function\n2. Call it with the given arguments\n3. Wrap the result in a ToolMessage\n4. Add ToolMessage to messages list\n\nThen loop back to call_model"]

    END_NODE(["⏹ END\nFinal messages list returned\nto our agent.py code"])

    START --> INJECT
    INJECT --> CALL_MODEL
    CALL_MODEL --> DECISION
    DECISION -->|"YES — tool_calls present\nLLM wants to use a tool"| TOOLS_NODE
    TOOLS_NODE -->|"Loop back with tool results\nadded to messages"| CALL_MODEL
    DECISION -->|"NO — no tool_calls\nLLM gave a final answer"| END_NODE

    style START fill:#d4edda,stroke:#28a745
    style END_NODE fill:#d4edda,stroke:#28a745
    style DECISION fill:#fff3cd,stroke:#ffc107
    style CALL_MODEL fill:#cce5ff,stroke:#004085
    style TOOLS_NODE fill:#f8d7da,stroke:#721c24
    style INJECT fill:#e2e3e5,stroke:#383d41
```

### 2.2 What Happens to the Messages List Each Round

Every time a node runs, it reads the messages list and adds to it.
Here is how it grows for a weather question:

```mermaid
sequenceDiagram
    participant S as State<br/>(messages list)
    participant CM as call_model node
    participant TN as tools node
    participant LLM as LLM Provider<br/>(via LiteLLM)
    participant T as get_weather()<br/>(tools.py)

    Note over S: messages = [<br/>  SystemMessage("You are a weather assistant"),<br/>  HumanMessage("Weather in London?")<br/>]

    S->>CM: Pass messages list

    CM->>LLM: Send messages
    LLM-->>CM: AIMessage — "I should call get_weather(city=London)"<br/>(contains tool_calls)
    CM->>S: Append AIMessage with tool_calls

    Note over S: messages = [...,<br/>  AIMessage(tool_calls=[get_weather("London")])<br/>]

    S->>TN: Pass messages list
    TN->>T: Call get_weather("London")
    T-->>TN: Return "15°C, partly cloudy"
    TN->>S: Append ToolMessage("15°C, partly cloudy")

    Note over S: messages = [...,<br/>  AIMessage(tool_calls),<br/>  ToolMessage("15°C, partly cloudy")<br/>]

    S->>CM: Pass updated messages list

    CM->>LLM: Send all messages including tool result
    LLM-->>CM: AIMessage — "The weather in London is 15°C and partly cloudy."<br/>(no tool_calls — this is the final answer)
    CM->>S: Append final AIMessage

    Note over S: Final state returned to agent.py ✓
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
        EXEC["AgentExecutor\nManages the task lifecycle\nSUBMITTED → WORKING → COMPLETED\nor FAILED or INPUT_REQUIRED"]
        ERR["Error Handler\nAuthenticationError → FAILED\nTimeoutError → FAILED\nAnything else → InternalError"]
        EXEC --- ERR
    end

    subgraph AGENT_LAYER["④ Agent Logic  —  agent.py"]
        HIST["_get_history(context_id)\nLoad previous messages\nfor this conversation"]
        STREAM["stream(query, context_id)\nOrchestrates the full call:\n1. Load history\n2. Call graph\n3. Save history\n4. Classify result"]
        CLASSIFY["_classify(text)\nIs the answer complete?\nOr does the agent need\nmore info from the user?"]
        HIST --- STREAM
        STREAM --- CLASSIFY
    end

    subgraph LG_LAYER["⑤ LangGraph  —  create_react_agent (framework code)"]
        LGRAPH["ReAct Graph\ncall_model ⟷ tools\nManages the Think→Act loop\nautomatically"]
    end

    subgraph MODEL_LAYER["⑥ LiteLLM  —  ChatLiteLLM"]
        LIT["Universal LLM Gateway\nOne interface → any provider\nConfigured by LLM_MODEL env var"]
    end

    subgraph PROVIDER_LAYER["⑦ LLM Providers"]
        P1["Anthropic Claude"]
        P2["OpenAI GPT"]
        P3["AWS Bedrock"]
        P4["Azure OpenAI"]
    end

    subgraph TOOLS_LAYER["Your Code  —  tools.py"]
        TOOL1["@tool functions\nYou write the body\nLangGraph calls them"]
    end

    USER --> HTTP_LAYER
    RPC --> EXEC_LAYER
    EXEC_LAYER --> AGENT_LAYER
    AGENT_LAYER --> LG_LAYER
    LG_LAYER --> MODEL_LAYER
    MODEL_LAYER --> PROVIDER_LAYER
    LG_LAYER --> TOOLS_LAYER

    style USER_LAYER fill:#e8f4fd,stroke:#2196F3
    style HTTP_LAYER fill:#fce4ec,stroke:#e91e63
    style EXEC_LAYER fill:#e8f5e9,stroke:#4caf50
    style AGENT_LAYER fill:#ede7f6,stroke:#673ab7
    style LG_LAYER fill:#e3f2fd,stroke:#1565c0,stroke-width:3px
    style MODEL_LAYER fill:#fff8e1,stroke:#f9a825
    style PROVIDER_LAYER fill:#f3e5f5,stroke:#7b1fa2
    style TOOLS_LAYER fill:#fbe9e7,stroke:#bf360c
```

**Reading the diagram top to bottom:**
- The **caller** never knows what framework is powering the agent — it only speaks A2A HTTP
- **Layers ① – ④** are code our factory generates for every agent
- **Layer ⑤** is LangGraph — the framework we chose, managing the loop
- **Layer ⑥** is LiteLLM — making the agent work with any AI provider
- **Layer ⑦** and **Tools** are the two things you swap per experiment and per agent

---

## 4. End-to-End Request Flow — Process Diagram

This shows the complete journey of one user message from arrival to response.

```mermaid
flowchart TD
    A(["User sends:\n'What is the weather in London?'"])

    B["FastAPI receives POST /\nValidates: task_id · context_id · message present"]

    C["AgentExecutor creates Task\nState = SUBMITTED"]

    D["start_work() called\nState = WORKING\nCaller is notified: 'Processing...'"]

    E["agent.stream() called\nLoads conversation history for context_id\nAppends HumanMessage to history"]

    F["LangGraph ainvoke() called\nPasses full messages list into graph"]

    G["LangGraph: Prepend system prompt\nCall LLM via LiteLLM"]

    H{"LLM response\ncontains tool_calls?"}

    I["Execute tool(s)\ne.g. get_weather('London') → '15°C'"]

    J["Add tool result to messages\nCall LLM again with updated history"]

    K["LLM gives final answer\n'The weather in London is 15°C'"]

    L["agent.py saves updated history\nfor this context_id"]

    M["_classify() checks the text\nDoes it contain a question back to user?"]

    N{"Classification\nresult?"}

    O["State = COMPLETED\nAnswer returned to caller"]

    P["State = INPUT_REQUIRED\nQuestion returned to caller\n(user must reply)"]

    Q["State = FAILED\nError message returned"]

    A --> B --> C --> D --> E --> F --> G --> H
    H -->|YES| I --> J --> H
    H -->|NO| K --> L --> M --> N
    N -->|"completed"| O
    N -->|"input_required"| P
    N -->|"error / empty"| Q

    style A fill:#d4edda,stroke:#28a745
    style O fill:#d4edda,stroke:#28a745
    style P fill:#fff3cd,stroke:#ffc107
    style Q fill:#f8d7da,stroke:#dc3545
    style H fill:#cce5ff,stroke:#004085
    style N fill:#cce5ff,stroke:#004085
```

---

## 5. Tool Binding — How a Tool Goes From Your Code to the LLM

```mermaid
flowchart LR
    subgraph DEV["Developer writes"]
        FUNC["@tool\ndef get_weather(city: str) -> str:\n    '''Get current weather for a city.'''\n    return call_weather_api(city)"]
    end

    subgraph LG["LangGraph reads @tool metadata"]
        SCHEMA["Generates JSON schema:\n{\n  name: 'get_weather',\n  description: 'Get current weather for a city.',\n  parameters: { city: string }\n}"]
    end

    subgraph LLM_SEES["LLM receives with every request"]
        PROMPT["System prompt\n+ conversation history\n+ list of available tools with schemas"]
    end

    subgraph LLM_DECIDES["LLM decides to use it"]
        CALL["Responds with:\ntool_calls: [\n  { name: 'get_weather', args: { city: 'London' } }\n]"]
    end

    subgraph LG_EXEC["LangGraph executes"]
        RUN["Finds get_weather function\nCalls get_weather(city='London')\nWraps result in ToolMessage"]
    end

    FUNC -->|"create_react_agent(tools=[...])"| SCHEMA
    SCHEMA --> PROMPT
    PROMPT --> LLM_DECIDES
    LLM_DECIDES --> RUN
    RUN -->|"Result added to messages\nLLM called again"| PROMPT

    style DEV fill:#fbe9e7,stroke:#bf360c
    style LG fill:#e3f2fd,stroke:#1565c0
    style LG_EXEC fill:#e3f2fd,stroke:#1565c0
    style LLM_SEES fill:#f3e5f5,stroke:#7b1fa2
    style LLM_DECIDES fill:#f3e5f5,stroke:#7b1fa2
```

---

## 6. Model Integration — How LiteLLM Connects to LangGraph

```mermaid
flowchart LR
    subgraph CODE["agent.py — one object, any provider"]
        OBJ["llm = ChatLiteLLM(\n    model=LLM_MODEL,\n    api_key=LLM_API_KEY,\n    api_base=LLM_API_BASE\n)"]
    end

    subgraph LITELLM["LiteLLM reads the model prefix"]
        R1["anthropic/claude-...  →  Anthropic API"]
        R2["openai/gpt-4o        →  OpenAI API"]
        R3["azure/deployment     →  Azure OpenAI"]
        R4["bedrock/claude-...   →  AWS Bedrock"]
    end

    subgraph PROVIDERS["LLM Providers"]
        P1["Anthropic"]
        P2["OpenAI"]
        P3["Azure"]
        P4["AWS Bedrock"]
    end

    OBJ -->|"Passed to create_react_agent(model=llm)"| LITELLM
    R1 --> P1
    R2 --> P2
    R3 --> P3
    R4 --> P4

    style CODE fill:#ede7f6,stroke:#673ab7
    style LITELLM fill:#fff8e1,stroke:#f9a825
    style PROVIDERS fill:#f3e5f5,stroke:#7b1fa2
```

**To switch providers: change one environment variable. No code changes.**

| To use | Set `LLM_MODEL` to |
|--------|--------------------|
| Anthropic Claude | `anthropic/claude-sonnet-4-5` |
| OpenAI GPT-4o | `openai/gpt-4o` |
| Azure OpenAI | `azure/your-deployment-name` |
| AWS Bedrock | `bedrock/anthropic.claude-sonnet-4-20250514-v1:0` |
| Local LiteLLM proxy | `claude-sonnet-4-5` with `LLM_API_BASE=http://localhost:4000` |

---

## 7. State Schema — What the Messages List Looks Like

```mermaid
flowchart TD
    subgraph STATE["MessagesState  —  the agent's working memory"]
        M1["[0] SystemMessage\n'You are a helpful weather assistant.\nNever make up data. Use only tool results.'\n\nAdded by: create_react_agent(prompt=...)"]
        M2["[1] HumanMessage\n'What is the weather in London?'\n\nAdded by: agent.py before calling ainvoke()"]
        M3["[2] AIMessage  (with tool_calls)\n'I need to call get_weather(city=London)'\n\nAdded by: call_model node (Round 1)"]
        M4["[3] ToolMessage\n'15°C, partly cloudy'\n\nAdded by: tools node after calling get_weather()"]
        M5["[4] AIMessage  (final — no tool_calls)\n'The weather in London is 15°C and partly cloudy.'\n\nAdded by: call_model node (Round 2)"]
    end

    M1 --> M2 --> M3 --> M4 --> M5

    NOTE["After ainvoke() returns:\nagent.py saves this full list back to\nself._history[context_id]\nso the next message in the same\nconversation remembers everything above"]

    STATE --> NOTE

    style M1 fill:#e2e3e5,stroke:#383d41
    style M2 fill:#cce5ff,stroke:#004085
    style M3 fill:#d1ecf1,stroke:#0c5460
    style M4 fill:#fff3cd,stroke:#856404
    style M5 fill:#d4edda,stroke:#155724
    style NOTE fill:#f8d7da,stroke:#721c24
```

---

## 8. Summary Table — What Each Layer Is Responsible For

| Layer | File | Responsibility | Who writes it |
|-------|------|---------------|---------------|
| HTTP + A2A | `__main__.py` | Receives HTTP requests, serves AgentCard and health endpoint | Generated by factory |
| Task Lifecycle | `agent_executor.py` | Tracks task state (SUBMITTED → WORKING → COMPLETED), catches errors | Generated by factory |
| Agent Logic | `agent.py` | Manages conversation history, calls LangGraph, classifies the final answer | Generated by factory |
| **LangGraph Graph** | `langgraph` library | Runs the Think → Act loop, decides when to call tools, manages state | **LangGraph framework** |
| LiteLLM Gateway | `langchain-litellm` library | Routes LLM calls to the right provider based on model name | **LiteLLM framework** |
| LLM Provider | External API | Generates text, decides whether to call tools | Third-party (Anthropic, OpenAI, etc.) |
| Tools | `tools.py` | Implements the actual business logic (call APIs, query databases) | **You write this** |

---

## 9. Code Location Reference

| What | Where |
|------|-------|
| LangGraph agent (template) | `templates/app/agent.py.tmpl` |
| Task lifecycle (template) | `templates/app/agent_executor.py.tmpl` |
| FastAPI server (template) | `templates/app/__main__.py.tmpl` |
| Config constants (template) | `templates/app/agent_config.py.tmpl` |
| Tool stubs (template) | `templates/app/tools.py` |
| Generated example agent | `tmp/agents/my_weather_agent/` |
| Factory — template renderer | `builder.py` |
| Factory — Docker build | `build-service/main.py` |
| Factory — K8s deploy | `deploy-service/main.py` |
| Full pipeline guide | `PIPELINE.md` |
| Full intern guide | `LANGGRAPH_GUIDE.md` |

---

*LangGraph track — Architecture Flow document*
*Branch: `feat/RIAI-7483-Audit-Trail`*
