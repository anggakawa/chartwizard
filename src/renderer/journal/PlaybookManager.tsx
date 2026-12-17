// Playbook manager modal: create/edit versioned playbooks and archive them.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Playbook } from '../../shared/trading/journal-v2-types';
import { api } from '../api';
import { errorText } from '../format';
import { CloseIcon } from '../icons';

export type PlaybookManagerProps = {
  playbooks: readonly Playbook[];
  onClose(): void;
  onChanged(): Promise<void> | void;
};

function itemCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

export function PlaybookManager({ playbooks, onClose, onChanged }: PlaybookManagerProps) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [checklistText, setChecklistText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    modalRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!busyRef.current) onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  function resetForm() {
    setEditingId(null);
    setName('');
    setDescription('');
    setChecklistText('');
    setFormError(null);
  }

  function startNew() {
    if (saving || archivingId !== null) return;
    resetForm();
  }

  function startEdit(playbook: Playbook) {
    if (saving || archivingId !== null || playbook.archivedAt !== null) return;
    setEditingId(playbook.id);
    setName(playbook.name);
    setDescription(playbook.description);
    setChecklistText(playbook.checklist.map(item => item.label).join('\n'));
    setFormError(null);
  }

  async function handleSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busyRef.current) return;
    const trimmedName = name.trim();
    if (trimmedName === '') {
      setFormError('Playbook name is required.');
      return;
    }
    const checklist = checklistText
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line !== '');
    busyRef.current = true;
    setSaving(true);
    setFormError(null);
    setListError(null);
    try {
      await api.journalSavePlaybook({
        ...(editingId !== null ? { id: editingId } : {}),
        name: trimmedName,
        description: description.trim(),
        checklist,
      });
      await onChanged();
      resetForm();
    } catch (err) {
      setFormError(errorText(err));
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  }

  async function handleArchive(playbook: Playbook) {
    if (busyRef.current) return;
    busyRef.current = true;
    setArchivingId(playbook.id);
    setListError(null);
    try {
      await api.journalArchivePlaybook(playbook.id);
      await onChanged();
      if (editingId === playbook.id) resetForm();
    } catch (err) {
      setListError(errorText(err));
    } finally {
      busyRef.current = false;
      setArchivingId(null);
    }
  }

  const disabled = saving || archivingId !== null;

  return (
    <div
      className="journal-modal-backdrop"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !busyRef.current) onClose();
      }}
    >
      <div
        className="journal-modal journal-playbooks-modal"
        data-testid="journal-playbooks-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Playbooks"
        tabIndex={-1}
        ref={modalRef}
      >
        <div className="journal-modal-head">
          <div>
            <h2>Playbooks</h2>
            <span className="journal-card-sub">Versioned checklists you can snapshot onto a trade review</span>
          </div>
          <button
            type="button"
            className="journal-icon-btn"
            aria-label="Close playbooks"
            data-testid="journal-playbooks-close"
            disabled={saving}
            onClick={onClose}
          >
            <CloseIcon size={15} />
          </button>
        </div>

        <div className="journal-modal-body">
          {listError !== null && <div className="journal-form-error" role="alert" data-testid="journal-playbook-list-error">{listError}</div>}

          <section className="journal-playbook-list-section">
            <div className="journal-playbook-list-head">
              <h3>Your playbooks</h3>
              <button
                type="button"
                className="journal-secondary-btn"
                data-testid="journal-playbook-new"
                disabled={disabled}
                onClick={startNew}
              >
                New playbook
              </button>
            </div>
            {playbooks.length === 0 ? (
              <div className="journal-empty journal-empty-sm">No playbooks yet. Create one below.</div>
            ) : (
              <ul className="journal-playbook-list">
                {playbooks.map(playbook => {
                  const archived = playbook.archivedAt !== null;
                  return (
                    <li
                      key={playbook.id}
                      className={`journal-playbook-row${archived ? ' is-archived' : ''}${editingId === playbook.id ? ' is-editing' : ''}`}
                      data-testid={`journal-playbook-row-${playbook.id}`}
                    >
                      <div className="journal-playbook-info">
                        <div className="journal-playbook-title">
                          <b>{playbook.name}</b>
                          <span className="journal-playbook-version">v{playbook.version}</span>
                          <span className="journal-playbook-count">{itemCountLabel(playbook.checklist.length)}</span>
                          {archived && <span className="journal-playbook-archived">Archived</span>}
                        </div>
                        {playbook.description.trim() !== '' && (
                          <p className="journal-playbook-desc">{playbook.description}</p>
                        )}
                      </div>
                      {!archived && (
                        <div className="journal-playbook-actions">
                          <button
                            type="button"
                            className="journal-secondary-btn"
                            data-testid={`journal-playbook-edit-${playbook.id}`}
                            disabled={disabled}
                            onClick={() => startEdit(playbook)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="journal-secondary-btn journal-danger-btn"
                            data-testid={`journal-playbook-archive-${playbook.id}`}
                            disabled={disabled}
                            onClick={() => { void handleArchive(playbook); }}
                          >
                            {archivingId === playbook.id ? 'Archiving…' : 'Archive'}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <form className="journal-playbook-form" onSubmit={handleSave}>
            <div className="journal-playbook-list-head">
              <h3>{editingId === null ? 'New playbook' : 'Edit playbook'}</h3>
            </div>

            <label className="journal-field">
              <span className="journal-field-label">Name</span>
              <input
                type="text"
                data-testid="journal-playbook-name"
                maxLength={80}
                placeholder="e.g. Breakout pullback"
                value={name}
                disabled={disabled}
                onChange={e => setName(e.target.value)}
              />
            </label>

            <label className="journal-field">
              <span className="journal-field-label">Description</span>
              <input
                type="text"
                data-testid="journal-playbook-description"
                maxLength={400}
                placeholder="What is this playbook for?"
                value={description}
                disabled={disabled}
                onChange={e => setDescription(e.target.value)}
              />
            </label>

            <label className="journal-field">
              <span className="journal-field-label">Checklist</span>
              <textarea
                data-testid="journal-playbook-checklist"
                rows={5}
                placeholder={'One item per line\nTrend aligned\nEntry at support\nRisk sized before entry'}
                value={checklistText}
                disabled={disabled}
                onChange={e => setChecklistText(e.target.value)}
              />
              <span className="journal-insights-note">One checklist item per line. Blank lines are ignored.</span>
            </label>

            {formError !== null && (
              <div className="journal-form-error" role="alert" data-testid="journal-playbook-error">{formError}</div>
            )}

            <div className="journal-form-actions journal-playbook-form-actions">
              <button
                type="button"
                className="journal-secondary-btn"
                data-testid="journal-playbook-cancel"
                disabled={saving}
                onClick={resetForm}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary journal-save-btn"
                data-testid="journal-playbook-save"
                disabled={disabled}
              >
                {saving ? 'Saving…' : 'Save playbook'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
