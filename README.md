# Agent Router

**Open it here: <https://ed13s.github.io/Agent/>**

Chat with a team of AI models, or let an agent work directly on your code. A manager picks the best model for each task, and the agent can read, edit and ship changes to your GitHub repositories or a folder on your computer.

## Chat mode

- Ask anything and the right specialist answers: research, code, reasoning, planning, review or quick answers.
- Chain specialists automatically, for example research first, then code.
- Start a message with `@research`, `@code`, `@reason`, `@plan`, `@review` or `@quick` to choose one yourself.
- Open the activity log under any answer to see which models ran and what they produced.

## Agent mode

- Open a GitHub repository or a local folder as your working directory.
- Ask for a fix, a refactor, a new feature or tests. The agent explores the project, edits files and checks its work.
- Every edit is staged for you to review first. Commit to a new branch and pull request, or write to your folder with an undo checkpoint.
- Turn on Plan first to approve a step-by-step plan before anything changes.
- On GitHub it can run your tests with GitHub Actions and fix failures, read git history, pull requests and issues, open issues, create repositories, enable Pages and check deployments.
- It reads project rules from files like `CLAUDE.md`, and remembers decisions between sessions.

## Desktop app (Mac and Windows)

The desktop app adds everything a web page cannot do:

- Work in any folder on your computer with no permission prompts, and run its tests, builds and commands.
- The agent fixes failing tests by running them, reading the errors, editing and running again until they pass.
- Check frontend work in a built-in headless browser: open your local site, read console errors, take screenshots and click around.
- Paste a screenshot or design and ask the agent to match it.
- Git history and status for local projects, type and lint checks, and an optional Docker sandbox for commands.
- Safe commands run automatically; anything else asks you in a native dialog first. Secrets files such as `.env` are never read.

Download it from the [Releases](../../releases) page. The app is not code-signed yet, so on Mac right-click it and choose Open the first time.

## Your data

- Chats and activity logs are saved on your device, and you can export them.
- Sign in with Google to sync chats, memory and settings across devices.
- Your keys go straight to OpenRouter and GitHub and are never synced.
- Light and dark themes, plus a free mode that costs nothing.

## License

All rights reserved. This project may only be used through its GitHub page or app. You may not view the source, copy, modify, edit or self-host it. See [LICENSE](LICENSE).
