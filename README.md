# Bengaluru Jobs MCP

Search public job listings from ten India job boards. Searches start with the last 24 hours and widen to 72 or 96 hours when needed. Results require an original posting date and an active application option on the live job page. LinkedIn hiring posts can help discover a job, but the linked job listing must pass the same checks. Candidate skills and years of experience are optional.

## Set up the project once

1. Install [Node.js](https://nodejs.org/en/download) 24 or newer.
2. Clone or download this repository and open its folder in PowerShell or Terminal.
3. Install the dependencies.

   ```sh
   npm ci --omit=optional
   ```

## Get your own Brave Search API key

Each person signs in with their own Brave Search API account. Local searches use that person's key and Brave plan. Access to the hosted Site or a job board does not supply a key for a local install.

1. Open the [Brave Search API Dashboard](https://api-dashboard.search.brave.com/) and sign up or sign in.
2. Verify your email if asked. Open **Plans** and activate a Search API plan after checking the current pricing and usage limits. Brave's setup guide says you need a card to activate a plan. [Brave setup guide](https://api-dashboard.search.brave.com/documentation/quickstart)
3. Open **API Keys → Add API Key**. Give it a name such as **Bengaluru Jobs** and copy the key.
4. Make a copy of `.env.example` in the same project folder and name it `.env`.

   **Windows PowerShell**

   ```powershell
   Copy-Item .env.example .env
   notepad .env
   ```

   **macOS or Linux**

   ```sh
   cp .env.example .env
   ```

   Open `.env` in a local text editor. Paste your key after the equals sign and save the file.

   ```dotenv
   BRAVE_SEARCH_API_KEY=replace_this_with_your_own_key
   ```

   Keep the real key in your local `.env`. Git ignores this file. Keep the example file empty and leave the key out of chats and MCP configuration. The launcher reads `.env` from the project folder, even when the app starts it from somewhere else. An existing `BRAVE_SEARCH_API_KEY` environment variable takes precedence.

## Add the MCP to your app

Choose one setup below. Use the full path to `scripts/stdio.mjs` in your copy of the project.

### Codex CLI

From the project folder in Windows PowerShell, run:

```powershell
codex mcp add bengaluru-jobs -- node (Resolve-Path .\scripts\stdio.mjs).Path
codex mcp list
```

On macOS or Linux, use `codex mcp add bengaluru-jobs -- node "$PWD/scripts/stdio.mjs"`. Restart Codex. [Codex MCP setup](https://developers.openai.com/codex/mcp)

### Claude Code

From the project folder in Windows PowerShell, run:

```powershell
claude mcp add --scope user --transport stdio bengaluru-jobs -- node (Resolve-Path .\scripts\stdio.mjs).Path
claude mcp list
```

On macOS or Linux, use `claude mcp add --scope user --transport stdio bengaluru-jobs -- node "$PWD/scripts/stdio.mjs"`. Restart Claude Code. [Claude Code MCP setup](https://code.claude.com/docs/en/mcp)

### Claude Desktop

1. Open **Settings → Developer → Edit Config**.
2. Add the JSON entry below, updating the full path. If the file already has an `mcpServers` section, put the `bengaluru-jobs` entry inside it.
3. Quit Claude Desktop completely and reopen it. [Claude Desktop local MCP setup](https://modelcontextprotocol.io/docs/develop/connect-local-servers)

```json
{
  "mcpServers": {
    "bengaluru-jobs": {
      "command": "node",
      "args": ["C:/Projects/bengaluru-jobs-mcp/scripts/stdio.mjs"]
    }
  }
}
```

If the app cannot find Node, replace `"command": "node"` with the full path to your Node executable. On Windows, `(Get-Command node).Source` shows it.

### Google Antigravity

**IDE:** Open the **…** menu in the agent panel → **MCP Servers → Manage MCP Servers → View raw config**. Add the same JSON entry shown for Claude Desktop. Update the path, save, and restart or refresh the MCP server. [Antigravity MCP setup](https://antigravity.google/docs/mcp/)

**CLI:** From the project folder in Windows PowerShell, run:

```powershell
agy mcp add bengaluru-jobs node (Resolve-Path .\scripts\stdio.mjs).Path
agy mcp list
```

On macOS or Linux, use `agy mcp add bengaluru-jobs node "$PWD/scripts/stdio.mjs"`.

## Run a first search

Ask the app:

> Use Bengaluru Jobs MCP to find Full Stack Developer jobs in Bengaluru posted in the last four days.

For a résumé search, share the file with the app or tell the coding agent which local résumé to read. Ask it to extract up to three job titles and relevant skills and then call `find_jobs_for_resume`. Tell it which location to use. Experience is optional. The tool receives the extracted criteria. It does not need the résumé file or contact details.

If the server is missing, check that Node is installed and the script path points to your project folder. If Brave rejects the key, confirm that the key belongs to your own active Search API plan, update `.env`, and restart the app.

## Hosted Site and mobile

The hosted ChatGPT Site is a separate deployment. It uses the production `BRAVE_SEARCH_API_KEY` stored in Site settings. External viewers open the private Site in a browser after the owner invites their ChatGPT email. The browser reads PDF, DOCX, TXT, or pasted résumé text and sends only the job criteria when searching.

Run `npm test` for the search and MCP integration tests. To build the hosted Worker, run `npm ci --ignore-scripts --omit=optional` followed by `npm run build`. Set the hosted key as a production Site secret. The local setup above runs independently of the hosted Site.
