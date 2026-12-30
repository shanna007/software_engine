/**
 * P2.T14 deployment & health-check module barrel (FR-16 / NFR-07).
 * Only Node.js built-ins (node:sqlite, node:child_process, node:http) are used.
 */
export {
  HEALTH_PATHS,
  HEALTH_REASONS,
  HEALTH_STATUS,
  REQUIRED_TABLES,
  createHealthHandlers,
  evaluateLiveness,
  evaluateReadiness,
  registerHealthRoutes,
} from './health.mjs';
export {
  buildBaseUrl,
  probeHttp,
  probeRuntime,
  resolveProbeHost,
  waitForReady,
} from './probe.mjs';
export {
  SUPERVISOR_EVENTS,
  computeRestartDelay,
  createLineSplitter,
  parseEventLine,
  safeWrite,
} from './events.mjs';
export {
  DEFAULT_RESTART_POLICY,
  SERVER_ENTRY,
  createSupervisor,
} from './supervisor.mjs';
export {
  resolveUploadDir,
  runPreflight,
} from './preflight.mjs';
export {
  DEFAULT_BACKUP_DIR_NAME,
  backupDatabase,
  defaultBackupName,
  listBackups,
} from './backup.mjs';
export {
  OPS_START_TIMEOUT_MS,
  buildDeploymentPlan,
  startDeployment,
} from './start.mjs';
