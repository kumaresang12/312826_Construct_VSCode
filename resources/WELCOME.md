# Welcome to Canvas

Canvas is an AI workspace inside VS Code that helps you go from idea to
implementation through a structured, collaborative workflow. You describe
what you want to build, and Canvas guides you through planning, visualizing,
and delivering it — with specialized AI agents that adapt to each phase of
the work.

## Getting Started

1. **Sign in** — Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`)
   and run `Canvas: Sign In`. This opens your browser to complete
   authentication with your Accenture account. Once signed in, your session
   is maintained automatically across restarts — no API key required.
2. **Create or open a project** — Run `Canvas: Create Project` from the
   Command Palette, or open a folder that already contains a `.canvas` file.
3. **Start chatting** — Open the Chat panel from the Canvas sidebar and
   send your first message. The workflow begins automatically.

---

## What You Can Do

### Chat with Specialized AI

The AI adapts its role to what you need at each moment — exploring your
codebase, designing architecture, writing code, debugging issues, or
publishing deliverables. You always talk through the same Chat panel; the
right specialist is selected automatically.

- **Multiple sessions** — Start separate conversations within the same
  project and switch between them from the Chat title bar.
- **Structured interactions** — When the AI needs your input, it can
  present interactive forms for clarification and clickable buttons for
  choosing next steps, rather than relying on plain text alone.
- **Project memory** — The AI remembers context across sessions within
  your project, so you can pick up where you left off.

### Plan and Visualize

Before any code is written, Canvas helps you think through the approach:

- **Plans** — The AI creates a plan document (`.md` file) named after
  your request (e.g. `plan-product-lifecycle-transformation-3fde126d.md`)
  capturing your requirements, constraints, and proposed solution.
- **Journeys** — Once a plan is ready, the AI builds an interactive
  journey graph (`.journey` file) that maps out phases, steps, and agents
  as a visual workflow. Open any `.journey` file to see and edit the graph.
  Artifact files are named descriptively from your request, making them
  easy to find and share.
- **Step outputs** — Each completed step produces a named output file
  (e.g. `assess-and-define-requirements.md`) collected in a dedicated
  output folder alongside the plan and journey.
- **Review and refine** — Approve or request changes to individual steps
  directly in the journey editor. The AI refines the plan based on your
  feedback.

### Map Agents and Tools

The journey editor lets you connect each step to the right agent or tool:

- **Extensions panel** — Browse available agents and tools from the
  Extensions view in the Canvas sidebar.
- **Map from the editor** — Select a journey step and choose "Explore
  Extensions" to find and assign an agent or tool to it.
- **Assign users** — Add team members to journey steps for visibility
  and accountability.

### Build

Once you approve the plan, the AI has full access to create and modify
your project:

- **Source code** — Create new files, make targeted edits to existing
  ones, rename, and delete.
- **Assets** — Save images, videos, and any other file types your
  project needs.
- **Git-backed** — Your project is saved and a git repository is
  initialized before implementation begins, so you always have a
  baseline to compare against.

### Publish and Execute

When a journey is complete, you can turn it into something reusable:

- **Publish** — Package a finished journey into a reusable agent that
  others can discover and use.
- **Execute** — Run a published journey agent and track its progress
  live, with status updates reflected on each journey node.

---

## The Workflow

Every project follows four stages. The AI cannot skip stages, and every
transition requires your approval — you always stay in control.

| Stage | What happens |
| ----- | ------------ |
| **THINKING** | The AI explores your workspace, asks questions, and drafts a plan. No files are created yet. |
| **PLAN_READY** | The plan becomes a visual journey. You review, refine, and approve the workflow before any code is written. |
| **APPROVED** | Implementation begins. The AI writes code, creates files, and builds out the project according to the approved journey. |
| **COMPLETE** | The work is done. Review what was built, ask questions, and discuss next steps. |

You can ask the AI to go back to a previous stage at any time if the
approach needs rethinking or the plan needs revision.

---

## Where to Find Things

| Item | Location |
| ---- | -------- |
| Chat | Canvas sidebar, or `Canvas: Open Chat` from the Command Palette |
| Project files | "Files" tree in the Canvas sidebar |
| Extensions | Canvas sidebar (agents and tools catalog) |
| Journey editor | Open any `.journey` file |
| Home | `Canvas: Open Home` from the Command Palette |
| Sign in | `Canvas: Sign In` from the Command Palette |
| Sign out | `Canvas: Sign Out` from the Command Palette |

---

Happy building.
