/** Asked before a panel closes over something the player wrote (T845). The words are those of the room editor. */
import React from 'react';
import { Button } from '../components/Button';
import { ModalFooter, ModalShell } from '../components/ModalShell';
import { useT } from '../lib/i18n';

export interface LeaveModalProps {
  onStay: () => void;
  onLeave: () => void;
}

export function LeaveModal({ onStay, onLeave }: LeaveModalProps): React.ReactElement {
  const t = useT();
  return (
    <ModalShell title={t('Leave without saving?')} onClose={onStay}>
      <ModalFooter>
        <Button kind="quiet" size="md" onClick={onStay}>
          {t('Keep editing')}
        </Button>
        <Button kind="danger" size="md" onClick={onLeave}>
          {t('Leave')}
        </Button>
      </ModalFooter>
    </ModalShell>
  );
}
