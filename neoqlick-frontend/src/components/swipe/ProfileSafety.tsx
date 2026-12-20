'use client';

import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { ReportForm } from './ReportForm';
import { Button } from '@/components/ui/Button';
import styles from './Swipe.module.css';

type ProfileSafetyProps = {
  nickname: string;
  /** Sends the report of the photo on screen; true when it was sent. */
  onReport: (reason: string, details: string) => Promise<boolean>;
  /** Blocks the person; true when it was done. Asked only after the person confirmed. */
  onBlock: () => Promise<boolean>;
};

/**
 * Report and block, out of the way and never one click: the report asks why, the block asks to be
 * confirmed (it ends any match and hides each of you from the other in the three apps). Each says
 * when it failed, here, because the dialog hides what is behind it.
 */
export function ProfileSafety({ nickname, onReport, onBlock }: ProfileSafetyProps) {
  const t = useTranslations('Swipe.profileView');
  const [mode, setMode] = useState<'none' | 'report' | 'block'>('none');
  const [failed, setFailed] = useState<'report' | 'block' | null>(null);
  const [pending, startTransition] = useTransition();

  function toggle(next: 'report' | 'block') {
    setFailed(null);
    setMode((current) => (current === next ? 'none' : next));
  }

  return (
    <div className={styles.safety}>
      <div className={styles.matchActions}>
        <button
          type="button"
          className={styles.reportLink}
          aria-expanded={mode === 'report'}
          onClick={() => toggle('report')}
        >
          {t('report')}
        </button>
        <button
          type="button"
          className={styles.reportLink}
          aria-expanded={mode === 'block'}
          onClick={() => toggle('block')}
        >
          {t('block')}
        </button>
      </div>
      {mode === 'report' ? (
        <ReportForm
          onSend={async (reason, details) => {
            const sent = await onReport(reason, details);
            if (!sent) setFailed('report');
          }}
          onCancel={() => setMode('none')}
        />
      ) : null}
      {mode === 'block' ? (
        <div className={styles.confirm}>
          <p>{t('blockLead', { nickname })}</p>
          <div className={styles.matchActions}>
            <Button
              type="button"
              variant="danger"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  setFailed(null);
                  if (!(await onBlock())) setFailed('block');
                })
              }
            >
              {pending ? t('blocking') : t('blockConfirm')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setMode('none')}>
              {t('cancel')}
            </Button>
          </div>
        </div>
      ) : null}
      {failed ? (
        <p role="alert" className={styles.error}>
          {failed === 'report' ? t('reportError') : t('blockError')}
        </p>
      ) : null}
    </div>
  );
}
