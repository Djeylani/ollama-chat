# Ollama Chat for VS Code

A minimal, local-first AI chat interface for VS Code. No telemetry, no cloud, no corporate tracking.

## Features

- 🚀 Direct connection to local Ollama
- 💬 Clean chat interface with streaming responses
- 🎨 Syntax highlighting for code
- 🔒 100% local and private
- ⚡ Fast and lightweight

## Prerequisites

1. **Install Ollama**
   ```bash
   # macOS/Linux
   curl -fsSL https://ollama.ai/install.sh | sh
   
   # Windows: Download from ollama.ai
   ```

2. **Pull a model**
   ```bash
   ollama pull deepseek-coder
   # or
   ollama pull qwen2.5-coder
   # or
   ollama pull llama3
   ```

## Installation

1. Clone this repository
2. Open in VS Code
3. Run `npm install`
4. Press F5 to launch extension development host
5. In the new window, press `Ctrl+Shift+P` and run "Ollama: Open Chat"

## Building .vsix

```bash
npm install -g @vscode/vsce
npm run compile
vsce package
```

Then install the `.vsix` file in VS Code.

## Configuration

Open VS Code settings and search for "Ollama":

- `ollama.apiUrl`: Ollama API URL (default: `http://localhost:11434`)
- `ollama.model`: Default model (default: `deepseek-coder`)

## Usage

1. Open command palette (`Ctrl+Shift+P`)
2. Run "Ollama: Open Chat"
3. Start chatting with your local AI

## Supported Models

Any model running in Ollama:
- deepseek-coder
- qwen2.5-coder
- codellama
- llama3
- mistral
- And more...

## License

MIT - Do whatever you want with it.
