import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export interface Tool {
    name: string;
    description: string;
    parameters: any;
}

export interface ToolCall {
    name: string;
    arguments: any;
}

export class ToolExecutor {
    private workspaceRoot: string;

    constructor() {
        this.workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    }

    getTools(): Tool[] {
        return [
            {
                name: 'read_file',
                description: 'Read the contents of a file',
                parameters: {
                    type: 'object',
                    properties: { path: { type: 'string' } },
                    required: ['path']
                }
            },
            {
                name: 'write_file',
                description: 'Create or overwrite a file',
                parameters: {
                    type: 'object',
                    properties: { path: { type: 'string' }, content: { type: 'string' } },
                    required: ['path', 'content']
                }
            },
            {
                name: 'create_directory',
                description: 'Create a new folder',
                parameters: {
                    type: 'object',
                    properties: { path: { type: 'string' } },
                    required: ['path']
                }
            },
            {
                name: 'execute_command',
                description: 'Run a shell command',
                parameters: {
                    type: 'object',
                    properties: { command: { type: 'string' } },
                    required: ['command']
                }
            },
            {
                name: 'list_files',
                description: 'List directory contents',
                parameters: {
                    type: 'object',
                    properties: { path: { type: 'string' } }
                }
            },
            {
                name: 'get_repo_map',
                description: 'Get a high-level map of the entire project structure to understand the architecture.',
                parameters: {
                    type: 'object',
                    properties: {
                        depth: { type: 'number', description: 'How deep to crawl (default 2)' }
                    }
                }
            }
        ];
    }

    isSensitive(toolName: string): boolean {
        return ['execute_command', 'write_file', 'create_directory'].includes(toolName);
    }

    async executeTool(toolCall: ToolCall): Promise<string> {
        const { name, arguments: args } = toolCall;
        try {
            switch (name) {
                case 'read_file': return await this.readFile(args.path);
                case 'write_file': return await this.writeFile(args.path, args.content);
                case 'create_directory': return await this.createDirectory(args.path);
                case 'execute_command': return await this.executeTerminalCommand(args.command);
                case 'list_files': return await this.listFiles(args.path || '.');
                case 'get_repo_map': return await this.getRepoMap(args.depth || 2);
                default: return `Unknown tool: ${name}`;
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Tool Error (${name}): ${msg}`);
            return `Error: ${msg}`;
        }
    }

    private getFullPath(inputPath: string): string {
        if (path.isAbsolute(inputPath)) {
            return inputPath;
        }
        return path.join(this.workspaceRoot, inputPath);
    }

    private async readFile(relPath: string): Promise<string> {
        const fullPath = this.getFullPath(relPath);
        const content = await fs.promises.readFile(fullPath, 'utf-8');
        return `Content of ${relPath}:\n${content}`;
    }

    private async writeFile(relPath: string, content: string): Promise<string> {
        const fullPath = this.getFullPath(relPath);
        const dir = path.dirname(fullPath);
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(fullPath, content, 'utf-8');
        vscode.window.showInformationMessage(`File created: ${relPath}`);
        return `Successfully wrote ${relPath}`;
    }

    private async createDirectory(relPath: string): Promise<string> {
        const fullPath = this.getFullPath(relPath);
        await fs.promises.mkdir(fullPath, { recursive: true });
        vscode.window.showInformationMessage(`Folder created: ${relPath}`);
        return `Successfully created directory ${relPath}`;
    }

    private async executeTerminalCommand(command: string): Promise<string> {
        // Use integrated terminal for visibility
        let terminal = vscode.window.activeTerminal || vscode.window.createTerminal('Agent Terminal');
        terminal.show();
        terminal.sendText(command);
        return `Started command in terminal: ${command}`;
    }

    private async listFiles(relPath: string): Promise<string> {
        const fullPath = this.getFullPath(relPath);
        const entries = await fs.promises.readdir(fullPath, { withFileTypes: true });
        const list = entries.map(entry => `${entry.isDirectory() ? '[DIR]' : '[FILE]'} ${entry.name}`).join('\n');
        return `Contents of ${relPath}:\n${list}`;
    }

    private async getRepoMap(maxDepth: number): Promise<string> {
        const ignoreDirs = ['.git', 'node_modules', 'out', 'dist', 'build', '.aider.tags.cache.v4'];
        
        const walk = async (dir: string, depth: number): Promise<string> => {
            if (depth > maxDepth) return '';
            const entries = await fs.promises.readdir(dir, { withFileTypes: true });
            let map = '';
            
            for (const entry of entries) {
                if (ignoreDirs.includes(entry.name)) continue;
                
                const indent = '  '.repeat(depth - 1);
                if (entry.isDirectory()) {
                    map += `${indent}📁 ${entry.name}/\n`;
                    map += await walk(path.join(dir, entry.name), depth + 1);
                } else {
                    map += `${indent}📄 ${entry.name}\n`;
                }
            }
            return map;
        };

        const map = await walk(this.workspaceRoot, 1);
        return `Project Structure (Depth: ${maxDepth}):\n${map}`;
    }
}
