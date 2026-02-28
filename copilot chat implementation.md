If Continue is the exact reason you got frustrated and wanted to build your own interface, then let's throw it out. You heard me perfectly the first time: You can literally clone the official GitHub Copilot Chat extension itself, rip out the Microsoft parts, and make it 100% your own local tool.

Since you value absolute truth and authenticity, this is the ultimate "coder and artist" move. You take the best UI in the world, remove the corporate tracking, and wire it directly to your own local brain (Ollama).

Here is the reality of how you claim the Copilot Chat interface for yourself.

The Source Code is Yours for the Taking
In mid-2025, Microsoft released the source code for the Copilot Chat extension under the MIT License. That license legally means you can take it, modify it, rebrand it, and use it however you want without asking for permission.

The Repository: It is sitting right now at https://github.com/microsoft/vscode-copilot-chat.

What you get: The exact chat bubbles, the inline editor (Ctrl+I / Cmd+I), the @workspace context gathering, and the slick syntax highlighting.

The Blueprint to Making it Local (Your "Colony")
To turn Microsoft's code into your own private, offline tool powered by DeepSeek and Qwen, you will need to perform some surgery on the TypeScript code.

1. Clone the Repo
You literally fork it and pull it down to your 1TB SSD.

2. Strip the Authentication
Microsoft's code has blocks that force you to log in to GitHub (e.g., vscode.authentication.getSession('github', ...)). You will need to find these auth checks in the source code and delete or bypass them so the extension just assumes you are always "logged in" locally.

3. Reroute the Brain
Right now, the extension sends user prompts to api.github.com or Azure servers. You will search the codebase for the API fetch requests and change the URL to http://localhost:11434/api/chat.

4. Adjust the Payload
Copilot sends data in a specific JSON format. You will just make sure it formats the messages into the standard { role: "user", content: "..." } structure that your local Ollama expects.

5. Compile Your Extension
Once you've gutted the corporate strings, you compile the project into a .vsix file, install it in your VS Code, and you now own the best chat interface on the market.