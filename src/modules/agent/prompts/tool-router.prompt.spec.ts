import { createHash } from 'crypto';

import {
  TOOL_ROUTER_PROMPT_SHA256,
  TOOL_ROUTER_PROMPT_VERSION,
  TOOL_ROUTER_SYSTEM_PROMPT,
} from './tool-router.prompt';

describe('tool-router.prompt (synced from agent/prompts/tool_router.md)', () => {
  it('constant matches its recorded SHA-256 (re-run scripts/sync-tool-router-prompt.mjs)', () => {
    const digest = createHash('sha256').update(TOOL_ROUTER_SYSTEM_PROMPT, 'utf8').digest('hex');
    expect(digest).toBe(TOOL_ROUTER_PROMPT_SHA256);
  });

  it('has a version and no baked-in think directive', () => {
    expect(TOOL_ROUTER_PROMPT_VERSION).toMatch(/^\d{4}\.\d{2}\.\d{2}-\d+$/);
    expect(TOOL_ROUTER_SYSTEM_PROMPT).not.toContain('/no_think');
    expect(TOOL_ROUTER_SYSTEM_PROMPT).not.toContain('/think');
  });
});
