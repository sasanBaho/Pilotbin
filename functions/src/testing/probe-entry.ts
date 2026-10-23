/**
 * Entry point of the TEST-ONLY probe codebase (D-032). Built by tsup.probe.config.ts into
 * tests/probe-functions/lib, outside the deployed `functions/` source, and loaded only by
 * firebase.test.json in the emulator. src/index.ts must never import from src/testing/.
 */
export {
  probeCreateCompanyFault,
  probeIntegrityCheck,
  probeManagerWrite,
  probeMemberRead,
  probeCompanyQuota,
  probePlanLimit,
  probeSweepTrials,
} from './probe';
