import type { UserSummaryDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import type { HubApiClient } from '../api/hub-client.js';
import { describeHubError } from '../utils/error-text.js';
import {
  type StaffFormError,
  type StaffRole,
  checkStaffForm,
  staffRights,
  suggestUsername,
} from '../utils/staff-form.js';
import { Icon } from './Icon.js';

const ROLES: readonly StaffRole[] = ['cashier', 'manager', 'owner'];

type Dialog =
  | { readonly kind: 'create' }
  | { readonly kind: 'pin'; readonly user: UserSummaryDto }
  | { readonly kind: 'edit'; readonly user: UserSummaryDto };

/**
 * Staff: the kassa is where employees are added (the cabinet says so). The owner adds a
 * cashier or manager, changes a name, role or PIN, switches someone off or removes them;
 * a manager may only see the list and unlock someone who typed a wrong PIN too often.
 */
export function StaffPage(props: {
  readonly api: HubApiClient;
  readonly role: StaffRole;
  readonly selfId: string;
  readonly onError: (err: unknown) => void;
}) {
  const { api, role, selfId, onError } = props;
  const rights = staffRights(role);
  const [users, setUsers] = useState<readonly UserSummaryDto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.listUsers();
      setUsers(res.users);
    } catch (err) {
      onError(err);
    } finally {
      setLoaded(true);
    }
  }, [api, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const done = (message: string) => {
    setDialog(null);
    setNotice(message);
    void load();
  };

  const unlock = async (u: UserSummaryDto) => {
    try {
      await api.unlockUser(u.id);
      setNotice(t('staff.unlocked', { name: u.fullName }));
    } catch (err) {
      onError(err);
    }
  };

  const toggleActive = async (u: UserSummaryDto) => {
    try {
      await api.updateUser(u.id, { isActive: !u.isActive });
      done(t(u.isActive ? 'staff.deactivated' : 'staff.activated', { name: u.fullName }));
    } catch (err) {
      onError(err);
    }
  };

  const remove = async (u: UserSummaryDto) => {
    if (!window.confirm(t('staff.deleteConfirm', { name: u.fullName }))) return;
    try {
      await api.deleteUser(u.id);
      done(t('staff.deleted', { name: u.fullName }));
    } catch (err) {
      onError(err);
    }
  };

  return (
    <section className="pos-page" data-testid="staff-page">
      <header className="pos-page-header">
        <div>
          <h2 className="pos-page-title pos-title-icon">
            <Icon name="user" />
            {t('staff.title')}
          </h2>
          <p className="pos-page-subtitle">
            {rights.canEdit ? t('staff.subtitle') : t('staff.subtitleManager')}
          </p>
        </div>
        {rights.canEdit && (
          <div className="pos-toolbar-row">
            <button
              type="button"
              className="pos-btn pos-btn-primary pos-title-icon"
              data-testid="staff-add-btn"
              onClick={() => {
                setNotice(null);
                setDialog({ kind: 'create' });
              }}
            >
              <Icon name="plus" />
              {t('staff.add')}
            </button>
          </div>
        )}
      </header>

      {notice && (
        <div className="pos-success-banner" role="status" data-testid="staff-notice">
          {notice}
        </div>
      )}

      <div className="pos-card pos-card-flush">
        {loaded && users.length === 0 ? (
          <p className="pos-empty">{t('staff.empty')}</p>
        ) : (
          <table className="pos-table" data-testid="staff-table">
            <thead>
              <tr>
                <th>{t('staff.col.name')}</th>
                <th>{t('staff.col.login')}</th>
                <th>{t('staff.col.role')}</th>
                <th>{t('staff.col.status')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const isSelf = u.id === selfId;
                return (
                  <tr key={u.id} data-testid={`staff-row-${u.username}`}>
                    <td>
                      <strong>{u.fullName}</strong>
                      {isSelf && <span className="pos-muted pos-small"> ({t('staff.you')})</span>}
                    </td>
                    <td className="pos-muted">{u.username}</td>
                    <td>{t(`staff.role.${u.role}`)}</td>
                    <td>
                      <span className={`pos-badge pos-badge-${u.isActive ? 'success' : 'warning'}`}>
                        {t(u.isActive ? 'staff.active' : 'staff.inactive')}
                      </span>
                    </td>
                    <td className="pos-num">
                      <div className="pos-detail-actions">
                        {rights.canUnlock && u.isActive && (
                          <button
                            type="button"
                            className="pos-btn"
                            title={t('staff.unlockHint')}
                            data-testid={`staff-unlock-${u.username}`}
                            onClick={() => void unlock(u)}
                          >
                            {t('staff.unlock')}
                          </button>
                        )}
                        {rights.canEdit && (
                          <>
                            <button
                              type="button"
                              className="pos-btn"
                              data-testid={`staff-pin-${u.username}`}
                              onClick={() => {
                                setNotice(null);
                                setDialog({ kind: 'pin', user: u });
                              }}
                            >
                              {t('staff.changePin')}
                            </button>
                            <button
                              type="button"
                              className="pos-btn"
                              data-testid={`staff-edit-${u.username}`}
                              onClick={() => {
                                setNotice(null);
                                setDialog({ kind: 'edit', user: u });
                              }}
                            >
                              {t('staff.edit')}
                            </button>
                            {!isSelf && (
                              <button
                                type="button"
                                className="pos-btn"
                                data-testid={`staff-toggle-${u.username}`}
                                onClick={() => void toggleActive(u)}
                              >
                                {t(u.isActive ? 'staff.deactivate' : 'staff.activate')}
                              </button>
                            )}
                            {!isSelf && (
                              <button
                                type="button"
                                className="pos-btn pos-btn-danger-soft"
                                data-testid={`staff-delete-${u.username}`}
                                onClick={() => void remove(u)}
                              >
                                {t('staff.delete')}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {dialog?.kind === 'create' && (
        <CreateStaffDialog
          api={api}
          onClose={() => setDialog(null)}
          onDone={(name) => done(t('staff.created', { name }))}
        />
      )}
      {dialog?.kind === 'pin' && (
        <PinDialog
          api={api}
          user={dialog.user}
          onClose={() => setDialog(null)}
          onDone={() => done(t('staff.pinChanged', { name: dialog.user.fullName }))}
        />
      )}
      {dialog?.kind === 'edit' && (
        <EditStaffDialog
          api={api}
          user={dialog.user}
          isSelf={dialog.user.id === selfId}
          onClose={() => setDialog(null)}
          onDone={() => done(t('staff.saved', { name: dialog.user.fullName }))}
        />
      )}
    </section>
  );
}

function DialogShell(props: {
  readonly title: string;
  readonly testId: string;
  readonly error: string | null;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onSubmit: () => Promise<void>;
  readonly children: ReactNode;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void props.onSubmit();
  };
  return (
    <div className="pos-modal-backdrop" data-testid={props.testId}>
      <form className="pos-modal-card" onSubmit={submit}>
        <div className="pos-modal-header">
          <h3 className="pos-modal-title pos-title-icon">
            <Icon name="user" />
            {props.title}
          </h3>
        </div>
        {props.children}
        {props.error && (
          <p className="pos-form-error" role="alert" data-testid="staff-form-error">
            {props.error}
          </p>
        )}
        <div className="pos-detail-actions">
          <button type="button" className="pos-btn" onClick={props.onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="pos-btn pos-btn-primary"
            disabled={props.busy}
            data-testid="staff-form-submit"
          >
            {t('common.save')}
          </button>
        </div>
      </form>
    </div>
  );
}

function Field(props: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="pos-form-group">
      <label className="pos-form-label" htmlFor={props.id}>
        {props.label}
      </label>
      {props.children}
      {props.hint && <p className="pos-muted pos-small">{props.hint}</p>}
    </div>
  );
}

function PinInputs(props: {
  readonly pin: string;
  readonly pinAgain: string;
  readonly onPin: (v: string) => void;
  readonly onPinAgain: (v: string) => void;
}) {
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 12);
  return (
    <>
      <Field id="staff-pin" label={t('staff.field.pin')} hint={t('staff.pinRule')}>
        <input
          id="staff-pin"
          className="pos-input"
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          data-testid="staff-pin-input"
          value={props.pin}
          onChange={(e) => props.onPin(digits(e.target.value))}
        />
      </Field>
      <Field id="staff-pin2" label={t('staff.field.pinAgain')}>
        <input
          id="staff-pin2"
          className="pos-input"
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          data-testid="staff-pin-again-input"
          value={props.pinAgain}
          onChange={(e) => props.onPinAgain(digits(e.target.value))}
        />
      </Field>
    </>
  );
}

function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (check: () => StaffFormError | null, act: () => Promise<void>) => {
    const bad = check();
    if (bad) {
      setError(t(bad));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await act();
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function CreateStaffDialog(props: {
  readonly api: HubApiClient;
  readonly onClose: () => void;
  readonly onDone: (name: string) => void;
}) {
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [role, setRole] = useState<StaffRole>('cashier');
  const [pin, setPin] = useState('');
  const [pinAgain, setPinAgain] = useState('');
  const s = useSubmit();

  return (
    <DialogShell
      title={t('staff.add')}
      testId="staff-create-modal"
      error={s.error}
      busy={s.busy}
      onClose={props.onClose}
      onSubmit={() =>
        s.run(
          () => checkStaffForm({ fullName, username, pin, pinAgain }),
          async () => {
            await props.api.createUser({ fullName, username, role, pin });
            props.onDone(fullName.trim());
          },
        )
      }
    >
      <Field id="staff-name" label={t('staff.field.name')}>
        <input
          id="staff-name"
          className="pos-input"
          data-testid="staff-name-input"
          autoFocus
          value={fullName}
          onChange={(e) => {
            setFullName(e.target.value);
            if (!usernameTouched) setUsername(suggestUsername(e.target.value));
          }}
        />
      </Field>
      <Field id="staff-login" label={t('staff.field.login')} hint={t('staff.loginRule')}>
        <input
          id="staff-login"
          className="pos-input"
          data-testid="staff-login-input"
          autoComplete="off"
          value={username}
          onChange={(e) => {
            setUsernameTouched(true);
            setUsername(e.target.value);
          }}
        />
      </Field>
      <Field id="staff-role" label={t('staff.field.role')}>
        <select
          id="staff-role"
          className="pos-input"
          data-testid="staff-role-select"
          value={role}
          onChange={(e) => setRole(e.target.value as StaffRole)}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {t(`staff.role.${r}`)}
            </option>
          ))}
        </select>
      </Field>
      <PinInputs pin={pin} pinAgain={pinAgain} onPin={setPin} onPinAgain={setPinAgain} />
    </DialogShell>
  );
}

function PinDialog(props: {
  readonly api: HubApiClient;
  readonly user: UserSummaryDto;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const [pin, setPin] = useState('');
  const [pinAgain, setPinAgain] = useState('');
  const s = useSubmit();
  return (
    <DialogShell
      title={t('staff.pinTitle', { name: props.user.fullName })}
      testId="staff-pin-modal"
      error={s.error}
      busy={s.busy}
      onClose={props.onClose}
      onSubmit={() =>
        s.run(
          () => checkStaffForm({ pin, pinAgain }),
          async () => {
            await props.api.resetUserPin(props.user.id, pin);
            props.onDone();
          },
        )
      }
    >
      <PinInputs pin={pin} pinAgain={pinAgain} onPin={setPin} onPinAgain={setPinAgain} />
    </DialogShell>
  );
}

function EditStaffDialog(props: {
  readonly api: HubApiClient;
  readonly user: UserSummaryDto;
  readonly isSelf: boolean;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const [fullName, setFullName] = useState(props.user.fullName);
  const [role, setRole] = useState<StaffRole>(props.user.role);
  const s = useSubmit();
  return (
    <DialogShell
      title={t('staff.editTitle')}
      testId="staff-edit-modal"
      error={s.error}
      busy={s.busy}
      onClose={props.onClose}
      onSubmit={() =>
        s.run(
          () => checkStaffForm({ fullName }),
          async () => {
            const patch: { fullName?: string; role?: StaffRole } = {};
            if (fullName.trim() !== props.user.fullName) patch.fullName = fullName;
            if (role !== props.user.role) patch.role = role;
            if (patch.fullName !== undefined || patch.role !== undefined) {
              await props.api.updateUser(props.user.id, patch);
            }
            props.onDone();
          },
        )
      }
    >
      <Field id="staff-edit-name" label={t('staff.field.name')}>
        <input
          id="staff-edit-name"
          className="pos-input"
          data-testid="staff-edit-name-input"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
        />
      </Field>
      <Field
        id="staff-edit-role"
        label={t('staff.field.role')}
        hint={props.isSelf ? t('staff.selfRoleHint') : undefined}
      >
        <select
          id="staff-edit-role"
          className="pos-input"
          data-testid="staff-edit-role-select"
          value={role}
          disabled={props.isSelf}
          onChange={(e) => setRole(e.target.value as StaffRole)}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {t(`staff.role.${r}`)}
            </option>
          ))}
        </select>
      </Field>
    </DialogShell>
  );
}
