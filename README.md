# Bengaluru Jobs MCP

Discover technology companies by area in HSR Layout, Bengaluru, and Hubballi with public Bangalore Startup Map records, OpenStreetMap office records, and the YC company directory. Startup Map records are attributed in the company results. The website lists discovered companies, their official sites, and careers-page status. The public Jina Reader service locates employer-linked hiring boards. It receives only public company URLs. The worker checks eligible public hiring boards in batches and requires the original posting date and an active same-job application form. Directory coverage and custom careers sites can be incomplete. Optional legacy job-board searches use Brave.

## Set up the project once

1. Install [Node.js](https://nodejs.org/en/download) 24 or newer.
2. Clone or download this repository and open its folder in PowerShell or Terminal.
3. Install the dependencies.

   ```sh
   npm ci --omit=optional
   ```

## Optional Brave key for legacy job-board searches

Company career searches and pasted-link checks use public sources. This key is for the LinkedIn, Naukri, and opt-in legacy job-board searches.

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

For a résumé search, share the file with the app or tell the coding agent which local résumé to read. Ask it to extract relevant skills and dated work history, then call `find_jobs_for_resume`. Choose HSR Layout, Bengaluru, Hubballi, or both cities. Internships and full-time work are estimated separately with overlapping months counted once in the total. For pasted jobs, use `check_job_link`.

If the server is missing, check that Node is installed and the script path points to your project folder. If Brave rejects the key, confirm that the key belongs to your own active Search API plan, update `.env`, and restart the app.

## Hosted Site and mobile

The hosted ChatGPT Site is a separate deployment. External viewers open the private Site in a browser after the owner invites their ChatGPT email. The browser reads PDF, DOCX, TXT, or pasted résumé text and sends only extracted job criteria and experience estimates when searching. Use the optional experience field to correct an estimate.

Run `npm test` for the search and MCP integration tests. To build the hosted Worker, run `npm ci --ignore-scripts --omit=optional` followed by `npm run build`. The local setup above runs independently of the hosted Site.
