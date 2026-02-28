# Quick Start

## 1. Install Dependencies
```bash
npm install
```

## 2. Compile TypeScript
```bash
npm run compile
```

## 3. Test the Extension
Press `F5` in VS Code to launch the Extension Development Host.

## 4. Use the Chat
In the new VS Code window:
- Look for the chat icon in the activity bar (left sidebar)
- Or press `Ctrl+Shift+P` and run "Ollama: Open Chat"

## 5. Make Sure Ollama is Running
```bash
# Check if Ollama is running
curl http://localhost:11434/api/tags

# If not, start it and pull a model
ollama pull deepseek-coder
```

## 6. Package for Distribution (Optional)
```bash
npm install -g @vscode/vsce
vsce package
```

This creates a `.vsix` file you can install in any VS Code instance.

## Troubleshooting

**Chat not responding?**
- Verify Ollama is running: `curl http://localhost:11434/api/tags`
- Check the model name in settings matches what you have pulled
- Open VS Code Developer Tools (`Help > Toggle Developer Tools`) to see errors

**Model not found?**
- Pull the model: `ollama pull deepseek-coder`
- Or change the model in settings to one you have

**Connection refused?**
- Make sure Ollama is running
- Check the API URL in settings (default: `http://localhost:11434`)
