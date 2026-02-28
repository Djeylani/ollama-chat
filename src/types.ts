export interface Message {
    role: 'user' | 'assistant' | 'tool' | 'system';
    content: string;
    tool_call_id?: string;
    tool_calls?: any[];
}

export interface ToolCall {
    id?: string;
    name: string;
    arguments: any;
}
