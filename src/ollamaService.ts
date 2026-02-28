import * as vscode from 'vscode';
import { Message, ToolCall } from './types';

export class OllamaService {
    private getConfig() {
        const config = vscode.workspace.getConfiguration('ollama');
        return {
            apiUrl: config.get<string>('apiUrl', 'http://localhost:11434'),
            model: config.get<string>('model', 'llama3.1:8b'),
            temperature: config.get<number>('temperature', 0.0),
            topP: config.get<number>('top_p', 1.0)
        };
    }

    async *streamChat(messages: Message[], tools?: any[], signal?: AbortSignal): AsyncGenerator<string | ToolCall> {
        const { apiUrl, model, temperature, topP } = this.getConfig();
        
        const requestBody: any = {
            model,
            messages,
            stream: true,
            options: {
                temperature,
                top_p: topP,
                stop: ["🔧", "Agent:", "User:", "<tool_response>", "Performed"]
            }
        };

        if (tools && tools.length > 0) {
            requestBody.tools = tools.map(t => ({
                type: 'function',
                function: t
            }));
        }
        
        const response = await fetch(`${apiUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody),
            signal
        });

        if (!response.ok) {
            throw new Error(`Ollama API error: ${response.statusText}`);
        }

        const reader = response.body?.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        if (!reader) {
            throw new Error('No response body');
        }

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    const json = JSON.parse(line);
                    if (json.message?.tool_calls) {
                        for (const toolCall of json.message.tool_calls) {
                            if (toolCall.function?.name) {
                                yield {
                                    name: toolCall.function.name,
                                    arguments: toolCall.function.arguments || {}
                                };
                            }
                        }
                    }
                    if (json.message?.content) {
                        yield json.message.content;
                    }
                    if (json.done) return;
                } catch (e) {
                    // Skip invalid JSON
                }
            }
        }
    }

    async listModels(): Promise<string[]> {
        const { apiUrl } = this.getConfig();
        
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 2000); // 2-second timeout for model listing

            const response = await fetch(`${apiUrl}/api/tags`, { signal: controller.signal });
            clearTimeout(timeoutId);

            if (!response.ok) {
                return [];
            }
            const data: any = await response.json();
            const models = data.models?.map((m: any) => m.name) || [];
            return models;
        } catch (error) {
            console.error('Ollama listModels failed:', error);
            return [];
        }
    }
}
