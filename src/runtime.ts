import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { isSea } from 'node:sea';

export function appRoot(): string {
  const override = process.env.PICKUP_APP_ROOT?.trim();
  if (override) return override;
  return isSea() ? dirname(process.execPath) : process.cwd();
}

export function runtimeRequire(): NodeRequire {
  const base = isSea()
    ? join(appRoot(), 'runtime', 'package.json')
    : join(appRoot(), 'package.json');
  return createRequire(base);
}
