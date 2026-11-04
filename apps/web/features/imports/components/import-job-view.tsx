'use client';

import { DEFAULT_CURRENCY } from '@pilotbin/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { Spinner } from '../../../components/ui/spinner';
import { companyHref } from '../../../lib/routes/company-href';
import { useCustomFields } from '../../catalog/queries/use-custom-fields';
import { useActiveCompany } from '../../company/company-context';
import {
  useCompanyEntitlement,
  useReadOnlyText,
  writesAllowed,
} from '../../company/entitlement-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { IMPORT_MESSAGES, importMessage } from '../import-messages';
import { stageOf } from '../import-steps';
import { IMPORT_TEXT } from '../import-text';
import { useImportJob } from '../queries/use-import-job';
import { CancelImportSheet } from './cancel-import-sheet';
import { CommitProgressView } from './commit-progress-view';
import { ConfirmImportSheet } from './confirm-import-sheet';
import { ImportResultView } from './import-result-view';
import { FileStep } from './file-step';
import { MappingFlow } from './mapping-flow';
import { PreviewStep } from './preview-step';
import { StepFrame } from './step-frame';

/**
 * One import's page (D-159 §4), `?job=…`, managers only. The job's status, live, decides the step,
 * so a reload or another manager lands on the same one. No job yet: the File step, which creates
 * one and puts its ID in the URL. Employees get the notice and no reads.
 */
export function ImportJobView() {
  const { role } = useActiveCompany();
  if (role !== 'manager') {
    return (
      <StepFrame step={null} heading={IMPORT_TEXT.title}>
        <FormAlert tone="info">{IMPORT_MESSAGES.managersOnly}</FormAlert>
      </StepFrame>
    );
  }
  return <ManagerJobView />;
}

function useMinuteClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 60_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

function ManagerJobView() {
  const { companyId } = useActiveCompany();
  const router = useRouter();
  const jobId = useSearchParams().get('job');
  // Jobs this tab created: while one loads, the File step stays (its upload is running).
  const ownJobs = useRef(new Set<string>());
  const loaded = useImportJob(companyId, jobId);
  const fields = useCustomFields(companyId);
  const { currency, timeZone } = useCompanyHeader(companyId);
  const { entitlement } = useCompanyEntitlement();
  const readOnly = useReadOnlyText()('import');
  const canWrite = writesAllowed(entitlement);
  const nowMs = useMinuteClock();
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const onJob = (id: string) => {
    ownJobs.current.add(id);
    router.replace(companyHref(companyId, 'importJob', { job: id }));
  };
  const toPastImports = () => {
    router.push(companyHref(companyId, 'imports'));
  };

  if (loaded.state === 'missing' || loaded.state === 'error') {
    return (
      <StepFrame step={null} heading={IMPORT_TEXT.title}>
        <FormAlert tone="error">
          {loaded.state === 'missing' ? IMPORT_TEXT.missing : IMPORT_TEXT.jobFailed}
        </FormAlert>
      </StepFrame>
    );
  }
  const ownLoading = loaded.state === 'loading' && jobId !== null && ownJobs.current.has(jobId);
  if ((loaded.state === 'loading' && !ownLoading) || fields.state === 'loading') {
    return (
      <StepFrame step={null} heading={IMPORT_TEXT.title}>
        <p role="status" className="flex items-center gap-2 text-fg-muted">
          <Spinner /> Loading…
        </p>
      </StepFrame>
    );
  }

  const job = loaded.state === 'ready' ? loaded.job : null;
  const stage = stageOf(job);
  const active = fields.state === 'ready' ? fields.active : [];
  const cancelSheet =
    jobId === null ? null : (
      <CancelImportSheet
        companyId={companyId}
        jobId={jobId}
        open={cancelling}
        onClose={() => {
          setCancelling(false);
        }}
        onCancelled={toPastImports}
      />
    );
  const openCancel = () => {
    setCancelling(true);
  };

  if (job === null || stage === 'file' || stage === 'reading' || stage === 'failed') {
    const stale =
      job?.status === 'uploaded' && jobId !== null && !ownJobs.current.has(jobId) ? jobId : null;
    return (
      <StepFrame step="file" heading={IMPORT_TEXT.headings.file} fileName={job?.file.name}>
        <FileStep
          companyId={companyId}
          reading={stage === 'reading'}
          notice={
            stage === 'failed'
              ? importMessage(job?.errorCode ?? null)
              : stale === null
                ? null
                : IMPORT_TEXT.file.lostUpload
          }
          staleJobId={stale}
          canWrite={canWrite}
          readOnlyNotice={readOnly}
          onJob={onJob}
        />
      </StepFrame>
    );
  }
  if (
    jobId !== null &&
    (stage === 'mapping' || stage === 'checking' || (stage === 'preview' && editing))
  ) {
    return (
      <>
        <MappingFlow
          companyId={companyId}
          jobId={jobId}
          job={job}
          fields={active}
          checking={stage === 'checking'}
          canWrite={canWrite}
          readOnlyNotice={readOnly}
          onCancel={openCancel}
          onBackToPreview={
            stage === 'preview'
              ? () => {
                  setEditing(false);
                }
              : null
          }
        />
        {cancelSheet}
      </>
    );
  }
  if (jobId !== null && stage === 'preview') {
    return (
      <>
        <PreviewStep
          companyId={companyId}
          jobId={jobId}
          job={job}
          fields={active}
          currency={currency ?? DEFAULT_CURRENCY}
          nowMs={nowMs}
          canWrite={canWrite}
          readOnlyNotice={readOnly}
          onEdit={() => {
            setEditing(true);
          }}
          onCancel={openCancel}
          onImport={() => {
            setConfirming(true);
          }}
        />
        <ConfirmImportSheet
          companyId={companyId}
          jobId={jobId}
          job={job}
          open={confirming}
          onClose={() => {
            setConfirming(false);
          }}
          onExpired={() => {
            setConfirming(false);
          }}
        />
        {cancelSheet}
      </>
    );
  }
  if (jobId !== null && stage === 'importing') {
    return (
      <CommitProgressView
        companyId={companyId}
        jobId={jobId}
        job={job}
        nowMs={nowMs}
        canWrite={canWrite}
        readOnlyNotice={readOnly}
      />
    );
  }
  if (jobId !== null && stage === 'finished') {
    return <ImportResultView companyId={companyId} jobId={jobId} job={job} timeZone={timeZone} />;
  }
  const text = job.status === 'expired' ? IMPORT_TEXT.ended.expired : IMPORT_TEXT.ended.cancelled;
  return (
    <StepFrame step={null} heading={IMPORT_TEXT.title} fileName={job.file.name}>
      <FormAlert tone="info">{text}</FormAlert>
      {stage === 'ended' && canWrite ? (
        <Link
          href={companyHref(companyId, 'importJob')}
          className="inline-flex min-h-12 items-center justify-center self-start rounded-full bg-go px-5 font-bold text-on-go hover:bg-go-hover"
        >
          {IMPORT_TEXT.ended.startNew}
        </Link>
      ) : null}
    </StepFrame>
  );
}
