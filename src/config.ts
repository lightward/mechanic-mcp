import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface RepoConfig {
  url?: string;
  branch: string;
  localPath: string;
}

export interface ServerConfig {
  docs: RepoConfig;
  tasks: RepoConfig;
  syncIntervalMinutes: number;
  offline: boolean;
  customData: boolean;
  index: {
    maxDocs: number;
  };
  dataDir: string;
}

const env = process.env;

function resolvePath(value: string | undefined, fallback: string): string {
  if (value && path.isAbsolute(value)) {
    return value;
  }

  if (value) {
    return path.resolve(value);
  }

  return fallback;
}

export function loadConfig(): ServerConfig {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const interval = Number(env.MECHANIC_SYNC_MINUTES);
  const projectRoot = path.resolve(moduleDir, '..');

  return {
    docs: {
      url: env.MECHANIC_DOCS_REPO_URL,
      branch: env.MECHANIC_DOCS_BRANCH || 'main',
      localPath: resolvePath(env.MECHANIC_DOCS_PATH, path.resolve(projectRoot, 'mechanic-docs')),
    },
    tasks: {
      url: env.MECHANIC_TASKS_REPO_URL,
      branch: env.MECHANIC_TASKS_BRANCH || 'main',
      localPath: resolvePath(env.MECHANIC_TASKS_PATH, path.resolve(projectRoot, 'mechanic-tasks')),
    },
    syncIntervalMinutes: Number.isFinite(interval) && interval >= 1 && interval <= 1440 ? interval : 5,
    offline: ['1', 'true'].includes(env.MECHANIC_OFFLINE?.toLowerCase() ?? ''),
    customData: Boolean(env.MECHANIC_DATA_PATH || env.MECHANIC_DOCS_PATH || env.MECHANIC_TASKS_PATH ||
      env.MECHANIC_DOCS_REPO_URL || env.MECHANIC_TASKS_REPO_URL),
    index: {
      maxDocs: Number(env.MECHANIC_INDEX_MAX_DOCS || 20000),
    },
    dataDir: resolvePath(env.MECHANIC_DATA_PATH, path.resolve(projectRoot, 'dist', 'data')),
  };
}
