import {
  cancelImportInputSchema,
  commitImportInputSchema,
  createImportJobInputSchema,
  createImportJobResultSchema,
  deleteImportTemplateInputSchema,
  deleteImportTemplateResultSchema,
  downloadImportReportInputSchema,
  downloadImportReportResultSchema,
  importJobStateSchema,
  resumeImportInputSchema,
  runPreviewInputSchema,
  runPreviewResultSchema,
  saveImportTemplateInputSchema,
  saveImportTemplateResultSchema,
  startParseInputSchema,
  type CompanyId,
  type ImportConfig,
  type ImportFileKind,
  type SaveImportTemplateInput,
} from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

/**
 * The import steps' calls (D-143, D-144). Each takes the requestId its screen keeps for one
 * submission, so a retry after a lost answer returns the same job, preview or mapping.
 */
export const createImportJob = (
  companyId: CompanyId,
  requestId: string,
  file: { name: string; size: number },
  kind: ImportFileKind,
) =>
  invoke('createImportJob', createImportJobInputSchema, createImportJobResultSchema, {
    companyId,
    requestId,
    fileName: file.name,
    sizeBytes: file.size,
    kind,
  });

export const startParse = (companyId: CompanyId, jobId: string, requestId: string) =>
  invoke('startParse', startParseInputSchema, importJobStateSchema, {
    companyId,
    jobId,
    requestId,
  });

export const cancelImport = (companyId: CompanyId, jobId: string, requestId: string) =>
  invoke('cancelImport', cancelImportInputSchema, importJobStateSchema, {
    companyId,
    jobId,
    requestId,
  });

export const runPreview = (
  companyId: CompanyId,
  jobId: string,
  requestId: string,
  config: ImportConfig,
) =>
  invoke('runPreview', runPreviewInputSchema, runPreviewResultSchema, {
    companyId,
    jobId,
    requestId,
    config,
  });

export const downloadImportReport = (companyId: CompanyId, jobId: string, requestId: string) =>
  invoke(
    'downloadImportReport',
    downloadImportReportInputSchema,
    downloadImportReportResultSchema,
    {
      companyId,
      jobId,
      requestId,
    },
  );

export const saveImportTemplate = (input: SaveImportTemplateInput) =>
  invoke(
    'saveImportTemplate',
    saveImportTemplateInputSchema,
    saveImportTemplateResultSchema,
    input,
  );

export const deleteImportTemplate = (companyId: CompanyId, requestId: string, templateId: string) =>
  invoke(
    'deleteImportTemplate',
    deleteImportTemplateInputSchema,
    deleteImportTemplateResultSchema,
    {
      companyId,
      requestId,
      templateId,
    },
  );

/** The commit (D-153): one request per confirm sheet, so a retry returns the state. */
export const commitImport = (companyId: CompanyId, jobId: string, requestId: string) =>
  invoke('commitImport', commitImportInputSchema, importJobStateSchema, {
    companyId,
    jobId,
    requestId,
  });

/** Resume a paused or stalled commit; the caller becomes who it runs as (D-153, D-159 §7). */
export const resumeImport = (companyId: CompanyId, jobId: string, requestId: string) =>
  invoke('resumeImport', resumeImportInputSchema, importJobStateSchema, {
    companyId,
    jobId,
    requestId,
  });
