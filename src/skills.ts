/**
 * Grimmory MCP Server - Skills
 *
 * The server offers the skills in skills/ to its clients, through MCP's Skills extension: how to use its tools for
 * common tasks. A client that does not know the extension sees them as resources, or not at all.
 */

import { fileURLToPath } from 'node:url';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import { logError } from './utils.js';

/** skills/ stands next to dist/ in the repository, the npm package and the Docker image alike. */
const SKILLS_FOLDER = fileURLToPath(new URL('../skills', import.meta.url));

/**
 * Read the skills once, for every server built with them. They are an extra: a skill that cannot be read is left out,
 * and without the folder there are none, which the log says and the tools do not depend on.
 */
export async function loadServedSkills(folder: string = SKILLS_FOLDER): Promise<SkillCatalog | undefined> {
  try {
    const skills = await loadSkills(folder, { onWarning: ({ path, message }) => logError(`Skills: ${path}: ${message}`) });
    if (skills.entries.length > 0) return skills;
    logError(`The server starts without its skills: there are none in ${folder}.`);
  } catch (error) {
    // The SDK puts each problem on a line of its own.
    const reason = (error instanceof Error ? error.message : String(error)).replace(/\s*\n\s*/g, ' ');
    logError(`The server starts without its skills: ${reason}`);
  }
  return undefined;
}
