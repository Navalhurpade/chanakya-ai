import type { ToolPermissionMode } from '../shared/chat-contracts';

export const WEB_TOOL_SELECTION_GUIDANCE = `For public web research, use search_web to find current information and sources; use scrape_web to read a page or article in detail. Do not use terminal commands such as curl, wget, or Invoke-WebRequest as substitutes for these tools. Use the terminal for actual shell tasks, project commands, tests, and builds.`;

export const USER_CLARIFICATION_GUIDANCE = `The ask_user tool is available to you in Ask and Agent mode. When the user explicitly asks you to ask questions or clarify details before proceeding, you MUST call ask_user immediately; do not claim that you lack a question-asking tool. Do not put unanswered questions in a plan, progress message, or final response. Group the needed questions into one form, wait for the user's answers, and then continue using those answers. Never use ask_user to ask permission to continue, to decide whether a task should proceed, or to offer a mode change; in Ask mode, call suggest_agent_mode when the only blocker is that workspace actions are unavailable.`;

export const EXECUTOR_TOOL_INVENTORY = `Executor tool inventory:
- Read-only: get_environment, list_files, read_file, search_web, scrape_web, memory_search.
- Task checklist: manage_todo, scoped to the conversation and automatically included in future turns while unfinished.
- Actions: terminal, edit_file, write_file, memory_save, memory_update, memory_delete.
- Downloads: create_downloadable_file for standalone generated text files; it never writes to the workspace.
- User clarification: ask_user, which pauses execution until the user submits structured answers.
- Use list_files/read_file to inspect repository content, edit_file for precise existing-source changes, and write_file only for new files or supported configuration files.`;

export function getWebToolAvailabilityGuidance(internetEnabled: boolean) {
  return internetEnabled
    ? 'search_web and scrape_web are available.'
    : 'The Internet toggle is off; search_web and scrape_web are unavailable. Do not fall back to terminal networking commands; explain that the user must enable Internet access for web research.';
}

export function getPermissionModeGuidance(mode: ToolPermissionMode) {
  switch (mode) {
    case 'ask':
      return 'Permission mode: Ask before actions. Call an action tool when needed; the app will request approval inline. Do not ask for approval in chat.';
    case 'allow-conversation':
      return 'Permission mode: Actions are allowed for this conversation. Use action tools only when needed to satisfy the user request.';
    case 'read-only':
      return 'Permission mode: Read-only. Action tools are unavailable; do not attempt terminal commands or file mutations. Explain any blocker if the request requires a change.';
  }
}
