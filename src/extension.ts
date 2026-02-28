import * as vscode from 'vscode';
import { ChatProvider } from './chatProvider';

export function activate(context: vscode.ExtensionContext) {
    const provider = new ChatProvider(context.extensionUri);
    
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('ollama.chatView', provider)
    );
    
    context.subscriptions.push(
        vscode.commands.registerCommand('ollama.openChat', () => {
            vscode.commands.executeCommand('workbench.view.extension.ollama-chat-sidebar');
        })
    );
}

export function deactivate() {}
