import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as diff from 'diff';
import { OllamaService } from './ollamaService';
import { ToolExecutor } from './toolExecutor';
import { Message } from './types';

export class ChatProvider implements vscode.WebviewViewProvider {
    private view?: vscode.WebviewView;
    private ollama: OllamaService;
    private toolExecutor: ToolExecutor;
    private messages: Message[] = [];
    private abortController?: AbortController;
    private toolResolver?: (approved: boolean) => void;

    constructor(private readonly extensionUri: vscode.Uri) {
        this.ollama = new OllamaService();
        this.toolExecutor = new ToolExecutor();
    }

    resolveWebviewView(webviewView: vscode.WebviewView) {
        this.view = webviewView;
        webviewView.webview.options = { 
            enableScripts: true, 
            localResourceRoots: [
                this.extensionUri,
                vscode.Uri.joinPath(this.extensionUri, 'media')
            ] 
        };
        webviewView.webview.html = this.getHtmlContent(webviewView.webview);
        webviewView.webview.onDidReceiveMessage(async (data) => {
            if (data.type === 'sendMessage') await this.handleUserMessage(data.message);
            else if (data.type === 'clearChat') this.messages = [];
            else if (data.type === 'stopGeneration') this.abortController?.abort();
            else if (data.type === 'toolApprovalResponse') {
                if (this.toolResolver) {
                    this.toolResolver(data.approved);
                    this.toolResolver = undefined;
                }
            }
            else if (data.type === 'getModels') {
                const models = await this.ollama.listModels();
                const currentModel = vscode.workspace.getConfiguration('ollama').get<string>('model');
                this.view?.webview.postMessage({ type: 'modelList', models, currentModel });
                
                // Restore history if it exists
                if (this.messages.length > 0) {
                    const history = this.messages.filter(m => m.role !== 'system');
                    if (history.length > 0) {
                        this.view?.webview.postMessage({ type: 'restoreHistory', messages: history });
                    }
                }
            }
        });
    }

    private async handleUserMessage(content: string) {
        const rootPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'unknown';
        let systemInstruction = '';
        let processedContent = content;

        // Stage 2: Handle Slash Commands (cleanly)
        const trimmed = content.trim();
        if (trimmed.startsWith('/explain')) {
            processedContent = `COMMAND: Explain. 
If a file is mentioned (using @ or #), you MUST use 'read_file' to see the code before explaining. 
If no file is mentioned, use the 'Project Context' map to give an architectural overview. 
DO NOT guess. DO NOT ask the user to run commands. 
INPUT: ${trimmed.slice(8).trim()}`;
        } else if (trimmed.startsWith('/fix')) {
            processedContent = `COMMAND: Fix. 
You MUST use 'read_file' to see the current code first. 
Identify and fix bugs. Provide the corrected code. 
DO NOT guess. DO NOT ask the user to run commands.
INPUT: ${trimmed.slice(4).trim()}`;
        } else if (trimmed.startsWith('/tests')) {
            processedContent = `COMMAND: Tests. 
You MUST use 'read_file' to see the code before writing tests. 
Generate comprehensive unit tests. 
DO NOT ask the user to run commands.
INPUT: ${trimmed.slice(6).trim()}`;
        } else if (trimmed.startsWith('/analyze')) {
            processedContent = `COMMAND: Analyze. 
If a file is mentioned (using @ or #), you MUST 'read_file' it first. Analysis without reading the code is FORBIDDEN. 
If no file is mentioned, perform a deep structural analysis using the 'Project Context' map. 
Identify scalability, security, and logic issues. 
DO NOT guess. DO NOT ask the user to run commands.
INPUT: ${trimmed.slice(8).trim()}`;
        } else if (trimmed.startsWith('/report')) {
            processedContent = `COMMAND: Report. 
Generate a comprehensive progress report for the current project. 
Summarize implemented features, identified issues, and recommended next steps based on the project map and any files you have read. 
INPUT: ${trimmed.slice(7).trim()}`;
        }

        // Stage 3: Path Symbol Resolver (@, #)
        // Normalize mentions like @src/app.ts or #README.md so the Agent sees clean paths
        processedContent = processedContent.replace(/[@#]([a-zA-Z0-9._\-\/]+)/g, '$1');

        // 1. Try to read from .agent-instructions file
        const instructionsPath = path.join(rootPath, '.agent-instructions');
        if (fs.existsSync(instructionsPath)) {
            try {
                systemInstruction = fs.readFileSync(instructionsPath, 'utf-8');
            } catch (e) {
                console.error('Failed to read .agent-instructions:', e);
            }
        }

        // 2. If no file, try to read from configuration
        if (!systemInstruction) {
            systemInstruction = vscode.workspace.getConfiguration('ollama').get<string>('systemInstruction') || '';
        }

        // 3. Fallback to default instruction
        if (!systemInstruction) {
            systemInstruction = `You are a professional Autonomous Agent. 
CRITICAL RULES:
1. TOOL-FIRST: If you need information, use a tool. NEVER ask the user to run a command for you.
2. NO SPECULATION: Never guess content. If you haven't used 'read_file' on a file, you know NOTHING about its internal logic.
3. GROUNDING: Your analysis must be based on actual code content retrieved via tools.
4. ACTION-ORIENTED: Don't just talk; execute the necessary tools to fulfill the request.
The current project root is: {rootPath}.`;
        }

        // Replace {rootPath} placeholder
        systemInstruction = systemInstruction.replace(/{rootPath}/g, rootPath);

        // Stage 1 Context: Add project map to system instructions if it's the first message
        if (this.messages.length === 0 || (this.messages.length === 1 && this.messages[0].role === 'system')) {
            const repoMap = await this.toolExecutor.executeTool({ name: 'get_repo_map', arguments: { depth: 2 } });
            systemInstruction += `\n\nProject Context:\n${repoMap}`;
        }

        // Maintain exactly ONE system message at the start
        if (this.messages.length > 0 && this.messages[0].role === 'system') {
            this.messages[0].content = systemInstruction;
        } else {
            this.messages.unshift({ role: 'system', content: systemInstruction });
        }

        // PUSH expanded prompt to memory, but POST original content to UI
        this.messages.push({ role: 'user', content: processedContent });
        this.view?.webview.postMessage({ type: 'userMessage', content }); 
        await this.generateResponse();
    }

    private async generateResponse() {
        const tools = this.toolExecutor.getTools();
        
        try {
            let isWorking = true;
            let stepCount = 0;
            const maxSteps = 10;

            while (isWorking && stepCount < maxSteps) {
                stepCount++;
                this.view?.webview.postMessage({ type: 'startAssistant' });
                this.abortController = new AbortController();
                let toolCallReceived = false;
                let assistantMessage = '';

                for await (const chunk of this.ollama.streamChat(this.messages, tools, this.abortController.signal)) {
                    if (typeof chunk === 'string') {
                        assistantMessage += chunk;
                        this.view?.webview.postMessage({ type: 'assistantChunk', content: chunk });
                    } else {
                        // Official tool call from Ollama
                        if (assistantMessage) {
                            this.messages.push({ role: 'assistant', content: assistantMessage });
                            assistantMessage = '';
                        }
                        
                        this.view?.webview.postMessage({ type: 'endAssistant' });
                        await this.handleToolExecution(chunk);
                        toolCallReceived = true;
                        break; 
                    }
                }

                if (!toolCallReceived) {
                    const calls = this.extractToolCalls(assistantMessage);
                    if (calls.length > 0) {
                        if (assistantMessage) {
                            this.messages.push({ role: 'assistant', content: assistantMessage });
                            assistantMessage = '';
                        }
                        this.view?.webview.postMessage({ type: 'endAssistant' });
                        await this.handleToolExecution(calls);
                    } else {
                        if (assistantMessage) {
                            this.messages.push({ role: 'assistant', content: assistantMessage });
                        }
                        this.view?.webview.postMessage({ type: 'endAssistant' });
                        isWorking = false;
                    }
                }
            }
        } catch (error: any) {
            if (error.name === 'AbortError') {
                this.view?.webview.postMessage({ type: 'endAssistant' });
                return;
            }
            const msg = error instanceof Error ? error.message : String(error);
            this.view?.webview.postMessage({ type: 'error', content: msg });
            this.view?.webview.postMessage({ type: 'endAssistant' });
        }
    }

    private extractToolCalls(text: string): any[] {
        const calls: any[] = [];
        let start = -1;
        let braceCount = 0;

        for (let i = 0; i < text.length; i++) {
            if (text[i] === '{') {
                if (braceCount === 0) start = i;
                braceCount++;
            } else if (text[i] === '}') {
                braceCount--;
                if (braceCount === 0 && start !== -1) {
                    const candidate = text.substring(start, i + 1);
                    try {
                        const parsed = JSON.parse(candidate);
                        if (parsed.name && parsed.arguments) {
                            if (parsed.arguments.filename && !parsed.arguments.path) parsed.arguments.path = parsed.arguments.filename;
                            calls.push(parsed);
                        }
                    } catch (e) {}
                    start = -1;
                }
            }
        }
        return calls;
    }

    private async handleToolExecution(toolCalls: any | any[]) {
        const calls = Array.isArray(toolCalls) ? toolCalls : [toolCalls];
        
        // Deduplicate calls in this batch to avoid redundant execution
        const uniqueCalls: any[] = [];
        const seen = new Set<string>();

        for (const call of calls) {
            const signature = `${call.name}:${JSON.stringify(call.arguments)}`;
            if (!seen.has(signature)) {
                seen.add(signature);
                uniqueCalls.push(call);
            }
        }
        
        for (const call of uniqueCalls) {
            // Push the assistant's tool call as content if not already pushed
            const callStr = JSON.stringify(call);
            if (!this.messages.some(m => m.role === 'assistant' && m.content.includes(callStr))) {
                this.messages.push({ role: 'assistant', content: callStr });
            }

            if (this.toolExecutor.isSensitive(call.name)) {
                // ... sensitive tool handling ...
                let diffHtml = '';
                if (call.name === 'write_file') {
                    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
                    const filePath = path.join(workspaceRoot, call.arguments.path);
                    if (fs.existsSync(filePath)) {
                        const oldContent = fs.readFileSync(filePath, 'utf-8');
                        const newContent = call.arguments.content;
                        const patches = diff.diffLines(oldContent, newContent);
                        patches.forEach(part => {
                            const color = part.added ? 'var(--vscode-terminal-ansiGreen)' : part.removed ? 'var(--vscode-terminal-ansiRed)' : 'inherit';
                            const prefix = part.added ? '+' : part.removed ? '-' : ' ';
                            const escapedValue = part.value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                            diffHtml += `<div style="color: ${color}; white-space: pre;">${prefix}${escapedValue}</div>`;
                        });
                    }
                }

                this.view?.webview.postMessage({ 
                    type: 'toolApprovalRequest', 
                    tool: call.name, 
                    args: call.arguments,
                    diff: diffHtml
                });
                
                const approved = await new Promise<boolean>(resolve => {
                    this.toolResolver = resolve;
                });

                if (!approved) {
                    const result = `Error: Action '${call.name}' was rejected by the user.`;
                    this.view?.webview.postMessage({ type: 'toolResult', result });
                    this.messages.push({ role: 'tool', content: result });
                    continue;
                }
            }

            this.view?.webview.postMessage({ type: 'toolCall', tool: call.name, args: call.arguments });
            const result = await this.toolExecutor.executeTool(call);
            this.view?.webview.postMessage({ type: 'toolResult', result });
            
            // Record the tool's result in the history
            this.messages.push({ 
                role: 'tool', 
                content: result
            });
        }
    }

    private getHtmlContent(webview: vscode.Webview): string {
        const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'markdown-it.min.js'));
        const prismScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'prism.js'));
        const prismStyleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'prism-tomorrow.css'));

        return `<!DOCTYPE html><html><head><meta charset="UTF-8">
        <link href="${prismStyleUri}" rel="stylesheet" />
        <script src="${scriptUri}"></script>
        <script src="${prismScriptUri}"></script>
        <style>
        body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-sideBar-background); height: 100vh; display: flex; flex-direction: column; margin: 0; overflow: hidden; }
        #chat-container { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 20px; scroll-behavior: smooth; }
        .message-row { display: flex; flex-direction: column; font-size: 13px; animation: fadeIn 0.3s ease-in; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(5px); } to { opacity: 1; transform: translateY(0); } }
        .message-header { font-size: 11px; font-weight: bold; opacity: 0.6; margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.5px; display: flex; align-items: center; gap: 6px; }
        .user .message-header { color: var(--vscode-symbolIcon-interfaceForeground); }
        .assistant .message-header { color: var(--vscode-symbolIcon-methodForeground); }
        .message-content { line-height: 1.6; color: var(--vscode-editor-foreground); padding-left: 4px; }
        .message-content p { margin: 0 0 12px 0; }
        .message-content code { background: rgba(255,255,255,0.08); padding: 2px 6px; border-radius: 4px; font-family: var(--vscode-editor-font-family); font-size: 0.9em; border: 1px solid rgba(255,255,255,0.05); }
        .message-content pre { background: var(--vscode-editor-background); padding: 14px; border-radius: 8px; overflow-x: auto; margin: 12px 0; border: 1px solid var(--vscode-panel-border); position: relative; box-shadow: 0 4px 12px rgba(0,0,0,0.2); }
        .message-content pre code { background: transparent; padding: 0; font-size: 12px; border: none; }
        .message-content ul, .message-content ol { padding-left: 24px; margin: 10px 0; }
        
        .copy-btn { position: absolute; top: 6px; right: 6px; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 4px 8px; border-radius: 4px; font-size: 10px; cursor: pointer; opacity: 0; transition: all 0.2s; z-index: 10; border: 1px solid var(--vscode-button-border); }
        .message-content pre:hover .copy-btn { opacity: 0.8; }
        .copy-btn:hover { opacity: 1 !important; background: var(--vscode-button-hoverBackground); color: var(--vscode-button-foreground); }

        .tool-block { margin: 10px 0; border-left: 4px solid var(--vscode-symbolIcon-methodForeground); background: rgba(255,255,255,0.03); padding: 10px 14px; border-radius: 0 6px 6px 0; }
        .tool-result { color: var(--vscode-terminal-ansiGreen); font-family: var(--vscode-editor-font-family); font-size: 11px; white-space: pre-wrap; margin-top: 8px; border-top: 1px solid rgba(255,255,255,0.05); padding-top: 8px; }
        .approval-block { margin: 15px 0; padding: 16px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-notificationsWarningIcon-foreground); border-radius: 8px; box-shadow: 0 8px 16px rgba(0,0,0,0.3); }
        .approval-header { font-weight: bold; color: var(--vscode-notificationsWarningIcon-foreground); margin-bottom: 12px; display: flex; align-items: center; gap: 8px; font-size: 12px; }
        .approval-details { font-family: var(--vscode-editor-font-family); font-size: 11px; background: rgba(0,0,0,0.3); padding: 10px; border-radius: 4px; margin-bottom: 16px; white-space: pre-wrap; word-break: break-all; max-height: 200px; overflow-y: auto; border: 1px solid var(--vscode-panel-border); }
        .diff-view { font-family: var(--vscode-editor-font-family); font-size: 11px; border: 1px solid var(--vscode-panel-border); border-radius: 4px; margin-bottom: 16px; max-height: 250px; overflow-y: auto; padding: 8px; background: #000; }
        .approval-actions { display: flex; gap: 10px; justify-content: flex-end; }
        .btn-allow { font-weight: bold; padding: 6px 16px !important; }
        .btn-deny { padding: 6px 16px !important; }
        
        .tool-call-json { display: none !important; }
        .thinking-indicator { color: var(--vscode-symbolIcon-methodForeground); font-style: italic; margin: 12px 0; display: flex; align-items: center; gap: 8px; font-size: 12px; background: rgba(255,255,255,0.05); padding: 4px 10px; border-radius: 4px; width: fit-content; }
        .thinking-indicator::before { content: "🤖"; }

        #input-container { padding: 12px; border-top: 1px solid var(--vscode-panel-border); }
        #input-wrapper { background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border); border-radius: 6px; padding: 4px; display: flex; flex-direction: column; }
        textarea { width: 100%; background: transparent; color: var(--vscode-input-foreground); border: none; padding: 8px; resize: none; outline: none; font-size: 13px; min-height: 40px; }
        button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 4px 14px; border-radius: 4px; cursor: pointer; }
        #model-select { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border); font-size: 11px; border-radius: 4px; padding: 2px; }
        #model-select option { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); }
        #stop { background: var(--vscode-statusBarItem-errorBackground); color: white; display: none; }

        #suggestion-menu { 
            position: absolute; bottom: 60px; left: 12px; right: 12px; 
            background: var(--vscode-dropdown-background); 
            border: 1px solid var(--vscode-dropdown-border); 
            border-radius: 6px; display: none; z-index: 1000;
            box-shadow: 0 4px 12px rgba(0,0,0,0.4);
            overflow: hidden;
        }
        .suggestion-item { 
            padding: 8px 12px; cursor: pointer; font-size: 12px; 
            border-bottom: 1px solid rgba(255,255,255,0.05);
            display: flex; flex-direction: column; gap: 2px;
        }
        .suggestion-item:last-child { border-bottom: none; }
        .suggestion-item:hover, .suggestion-item.selected { background: var(--vscode-list-hoverBackground); }
        .suggestion-name { font-weight: bold; color: var(--vscode-symbolIcon-methodForeground); }
        .suggestion-desc { font-size: 10px; opacity: 0.7; }
        </style></head><body><div id="chat-container"></div>
        <div id="suggestion-menu"></div>
        <div id="input-container"><div id="input-wrapper">
        <textarea id="input" placeholder="Type / for commands..." rows="1"></textarea>
        <div style="display:flex; justify-content:space-between; padding:4px 8px;">
        <select id="model-select"></select>
        <div><button id="clear" style="background:transparent;color:inherit;opacity:0.6;">Clear</button><button id="stop">Stop</button><button id="send">Send</button></div>
        </div></div></div><script>
        (function() {
            const vscode = acquireVsCodeApi(); 
            const md = window.markdownit({ 
                html: true, 
                linkify: true, 
                typographer: true,
                highlight: function (str, lang) {
                    if (lang && window.Prism && window.Prism.languages[lang]) {
                        try {
                            return '<pre class="language-' + lang + '"><code>' +
                                   window.Prism.highlight(str, window.Prism.languages[lang], lang) +
                                   '</code></pre>';
                        } catch (__) {}
                    }
                    return '<pre class="language-none"><code>' + md.utils.escapeHtml(str) + '</code></pre>';
                }
            });
            const container = document.getElementById('chat-container'); 
            const input = document.getElementById('input');
            const sendBtn = document.getElementById('send'); 
            const stopBtn = document.getElementById('stop'); 
            const modelSelect = document.getElementById('model-select');
            const suggestionMenu = document.getElementById('suggestion-menu');
            let currentAssistantMsg = null;
            let assistantText = '';

            const commands = [
                { name: '/explain', desc: 'Explain code or project' },
                { name: '/fix', desc: 'Fix bugs or anti-patterns' },
                { name: '/tests', desc: 'Generate unit tests' },
                { name: '/analyze', desc: 'Deep technical analysis' },
                { name: '/report', desc: 'Generate progress report' }
            ];
            let selectedIndex = 0;

            function showSuggestions(filter = '') {
                const filtered = commands.filter(c => c.name.startsWith(filter));
                if (filtered.length === 0) {
                    suggestionMenu.style.display = 'none';
                    return;
                }
                
                let html = '';
                for (let i = 0; i < filtered.length; i++) {
                    const c = filtered[i];
                    const isSelected = i === selectedIndex;
                    html += '<div class="suggestion-item ' + (isSelected ? 'selected' : '') + '" data-name="' + c.name + '">' +
                            '<div class="suggestion-name">' + c.name + '</div>' +
                            '<div class="suggestion-desc">' + c.desc + '</div>' +
                            '</div>';
                }
                suggestionMenu.innerHTML = html;
                suggestionMenu.style.display = 'block';
                
                // Click handlers
                suggestionMenu.querySelectorAll('.suggestion-item').forEach(item => {
                    item.onclick = () => {
                        input.value = item.dataset.name + ' ';
                        suggestionMenu.style.display = 'none';
                        input.focus();
                    };
                });
            }

            input.addEventListener('input', (e) => {
                const val = input.value;
                if (val.startsWith('/') && !val.includes(' ')) {
                    showSuggestions(val);
                } else {
                    suggestionMenu.style.display = 'none';
                }
            });

            input.addEventListener('keydown', (e) => { 
                if (suggestionMenu.style.display === 'block') {
                    const items = suggestionMenu.querySelectorAll('.suggestion-item');
                    if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        selectedIndex = (selectedIndex + 1) % items.length;
                        showSuggestions(input.value);
                    } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        selectedIndex = (selectedIndex - 1 + items.length) % items.length;
                        showSuggestions(input.value);
                    } else if (e.key === 'Enter' || e.key === 'Tab') {
                        e.preventDefault();
                        const selected = items[selectedIndex];
                        if (selected) {
                            input.value = selected.dataset.name + ' ';
                            suggestionMenu.style.display = 'none';
                            selectedIndex = 0;
                        }
                    } else if (e.key === 'Escape') {
                        suggestionMenu.style.display = 'none';
                    }
                    return;
                }

                if (e.key === 'Enter' && !e.shiftKey) { 
                    e.preventDefault(); 
                    handleSend(); 
                } 
            });

            // Initial request with a slight delay
            setTimeout(() => {
                vscode.postMessage({ type: 'getModels' });
            }, 500);

            function createMessageRow(role) {
                const row = document.createElement('div'); row.className = 'message-row ' + role;
                const header = document.createElement('div'); header.className = 'message-header'; header.textContent = role === 'user' ? 'You' : 'Agent';
                const content = document.createElement('div'); content.className = 'message-content';
                row.appendChild(header); row.appendChild(content); container.appendChild(row); container.scrollTop = container.scrollHeight; return content;
            }

            function attachCopyButtons() {
                document.querySelectorAll('pre').forEach(pre => {
                    if (pre.querySelector('.copy-btn')) return;
                    const btn = document.createElement('button');
                    btn.className = 'copy-btn';
                    btn.textContent = 'Copy';
                    btn.onclick = () => {
                        const code = pre.querySelector('code').innerText;
                        navigator.clipboard.writeText(code);
                        btn.textContent = 'Copied!';
                        setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
                    };
                    pre.appendChild(btn);
                });
            }

            function filterToolJson(text) {
                // 1. Normalize smart quotes that models sometimes output
                let normalized = text.replace(/[\u201C\u201D\u2018\u2019]/g, '"');
                
                let result = '';
                let lastIndex = 0;
                let braceCount = 0;
                let startPos = -1;

                for (let i = 0; i < normalized.length; i++) {
                    if (normalized[i] === '{') {
                        if (braceCount === 0) startPos = i;
                        braceCount++;
                    } else if (normalized[i] === '}') {
                        if (braceCount > 0) {
                            braceCount--;
                            if (braceCount === 0 && startPos !== -1) {
                                // Full object found
                                const candidate = normalized.substring(startPos, i + 1);
                                try {
                                    const parsed = JSON.parse(candidate);
                                    if (parsed.name) {
                                        result += normalized.substring(lastIndex, startPos);
                                        result += '<div class="thinking-indicator">🤖 Thinking: ' + parsed.name + '...</div><div class="tool-call-json">' + candidate + '</div>';
                                        lastIndex = i + 1;
                                    }
                                } catch (e) {
                                    // Not valid tool JSON, keep searching
                                }
                                startPos = -1;
                            }
                        }
                    }
                }

                // Handle streaming (partial JSON)
                if (braceCount > 0 && startPos !== -1) {
                    const partial = normalized.substring(startPos);
                    // Check if it looks like a tool call start: {"name":
                    if (partial.includes('"name":')) {
                        result += normalized.substring(lastIndex, startPos);
                        const match = partial.match(/"name":\s*"(\w+)"/);
                        const toolName = match ? match[1] : '...';
                        result += '<div class="thinking-indicator">🤖 Thinking: ' + toolName + '...</div><div class="tool-call-json">' + partial + '</div>';
                        lastIndex = normalized.length;
                    }
                }

                result += normalized.substring(lastIndex);
                return result;
            }

            const handleSend = () => { 
                const val = input.value.trim(); 
                if (val) { 
                    vscode.postMessage({ type: 'sendMessage', message: val }); 
                    input.value = ''; 
                    suggestionMenu.style.display = 'none';
                } 
            };

            sendBtn.addEventListener('click', handleSend);
            stopBtn.addEventListener('click', () => {
                vscode.postMessage({ type: 'stopGeneration' });
                sendBtn.style.display = 'block';
                stopBtn.style.display = 'none';
            });
            document.getElementById('clear').addEventListener('click', () => {
                vscode.postMessage({ type: 'clearChat' });
            });

            window.addEventListener('message', event => {
                const m = event.data;
                switch (m.type) {
                    case 'clearChat':
                        container.innerHTML = '';
                        break;
                    case 'error':
                        const errRow = createMessageRow('assistant');
                        errRow.style.color = 'var(--vscode-errorForeground)';
                        errRow.innerHTML = '<strong>Error:</strong> ' + m.content;
                        break;
                    case 'modelList':
                        modelSelect.innerHTML = m.models.map(mdName => {
                            var selected = mdName === m.currentModel ? ' selected' : '';
                            return '<option value="' + mdName + '"' + selected + '>' + mdName + '</option>';
                        }).join('');
                        break;
                    case 'restoreHistory':
                        container.innerHTML = ''; 
                        m.messages.forEach(msg => {
                            const content = createMessageRow(msg.role);
                            if (msg.role === 'assistant') {
                                content.innerHTML = md.render(filterToolJson(msg.content));
                            } else {
                                content.innerHTML = md.render(msg.content);
                            }
                        });
                        if (window.Prism) Prism.highlightAll();
                        attachCopyButtons();
                        break;
                    case 'userMessage':
                        createMessageRow('user').innerHTML = md.render(m.content);
                        if (window.Prism) Prism.highlightAll();
                        attachCopyButtons();
                        break;
                    case 'startAssistant':
                        sendBtn.style.display = 'none';
                        stopBtn.style.display = 'block';
                        input.disabled = true;
                        currentAssistantMsg = createMessageRow('assistant');
                        assistantText = '';
                        break;
                    case 'assistantChunk':
                        if (currentAssistantMsg) {
                            assistantText += m.content;
                            currentAssistantMsg.innerHTML = md.render(filterToolJson(assistantText));
                            container.scrollTop = container.scrollHeight;
                        }
                        break;
                    case 'endAssistant':
                        sendBtn.style.display = 'block';
                        stopBtn.style.display = 'none';
                        input.disabled = false;
                        if (currentAssistantMsg) {
                            currentAssistantMsg.innerHTML = md.render(filterToolJson(assistantText));
                        }
                        currentAssistantMsg = null;
                        if (window.Prism) Prism.highlightAll();
                        attachCopyButtons();
                        break;
                    case 'toolCall':
                        var tb = document.createElement('div');
                        tb.className = 'tool-block';
                        tb.innerHTML = '<b>🔧 ' + m.tool + '</b>';
                        container.appendChild(tb);
                        break;
                    case 'toolApprovalRequest':
                        var div = document.createElement('div');
                        div.className = 'approval-block';
                        var detail = m.tool === 'execute_command' ? m.args.command : m.args.path;
                        var diffSection = m.diff ? '<div class="diff-view">' + m.diff + '</div>' : '';
                        div.innerHTML = '<div class="approval-header">🛡️ Permission Required: ' + m.tool + '</div>' +
                                        '<div class="approval-details">' + detail + '</div>' +
                                        diffSection +
                                        '<div class="approval-actions">' +
                                            '<button class="btn-deny">Deny</button>' +
                                            '<button class="btn-allow">Allow</button>' +
                                        '</div>';
                        container.appendChild(div);
                        container.scrollTop = container.scrollHeight;

                        div.querySelector('.btn-allow').onclick = function() {
                            div.remove();
                            vscode.postMessage({ type: 'toolApprovalResponse', approved: true });
                        };
                        div.querySelector('.btn-deny').onclick = function() {
                            div.remove();
                            vscode.postMessage({ type: 'toolApprovalResponse', approved: false });
                        };
                        break;
                    case 'toolResult':
                        var lastTool = container.querySelector('.tool-block:last-child');
                        if (lastTool) {
                            var res = document.createElement('div');
                            res.className = 'tool-result';
                            res.textContent = m.result;
                            lastTool.appendChild(res);
                        }
                        break;
                }
            });
        })();
    </script></body></html>`;
    }
}
