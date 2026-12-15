#!/usr/bin/env node
import { parseMcpArgs, startStdioServer } from './mcpServer.mjs';

try {
  const { profile } = parseMcpArgs(process.argv.slice(2));
  startStdioServer({ profile });
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
