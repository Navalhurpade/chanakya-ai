import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  CircleX,
  LoaderCircle,
  Mail,
  Paperclip,
  Send,
  X,
} from 'lucide-react';
import {
  resolveEmailAttachments,
  type EmailCardState,
} from '../shared/email-contracts';
import { useChatStore } from '../stores/chat-store';
import {
  completeEmailSend,
  failEmailSend,
  getEmailAutoCollapseDelay,
  getEmailValidationError,
  isEmailAddressInputValid,
  startEmailSend,
  updateEmailDraft,
} from './email-card-state';

type EmailCardProps = {
  conversationId: string;
  messageId: string;
  toolCallId: string;
  state: EmailCardState;
};

export function EmailCard(props: EmailCardProps) {
  if (props.state.status === 'sent')
    return <EmailSentCard state={props.state} />;
  return <EmailComposeCard {...props} />;
}

function EmailComposeCard({
  conversationId,
  messageId,
  toolCallId,
  state,
}: EmailCardProps) {
  const permissionMode = useChatStore(
    (store) =>
      store.conversations.find(
        (conversation) => conversation.id === conversationId,
      )?.toolPermissionMode ?? 'ask',
  );
  const fieldId = useId();
  const editable = state.status === 'draft' || state.status === 'failed';
  const validationError = getEmailValidationError(state);
  const sendBlockedReason =
    permissionMode === 'read-only'
      ? 'Read-only mode blocks sending email.'
      : (validationError ?? null);
  const canSend = editable && sendBlockedReason === null;

  function commit(patch: Parameters<typeof updateEmailDraft>[1]) {
    useChatStore
      .getState()
      .transitionEmailCard(
        conversationId,
        messageId,
        toolCallId,
        state,
        (current) => updateEmailDraft(current, patch),
      );
  }

  async function send() {
    const store = useChatStore.getState();
    const started = store.transitionEmailCard(
      conversationId,
      messageId,
      toolCallId,
      state,
      (current) => startEmailSend(current, permissionMode),
    );
    if (!started) return;

    try {
      const conversation = store.conversations.find(
        (item) => item.id === conversationId,
      );
      const attachments = resolveEmailAttachments(
        started.attachmentNames,
        conversation?.messages.flatMap(
          (message) => message.attachments ?? [],
        ) ?? [],
      );
      const result = await window.chanakya.email.sendDraft({
        conversationId,
        toolCallId,
        to: started.to,
        cc: started.cc,
        subject: started.subject,
        body: started.body,
        attachments,
        driveAttachmentIds: started.driveAttachments.map(
          (attachment) => attachment.id,
        ),
        toolPermissionMode: permissionMode,
      });
      useChatStore
        .getState()
        .transitionEmailCard(
          conversationId,
          messageId,
          toolCallId,
          started,
          (current) => completeEmailSend(current, result),
        );
    } catch (error) {
      useChatStore
        .getState()
        .transitionEmailCard(
          conversationId,
          messageId,
          toolCallId,
          started,
          (current) => failEmailSend(current, formatSendError(error)),
        );
    }
  }

  const statusText =
    state.status === 'sending'
      ? 'Sending…'
      : state.status === 'failed'
        ? 'Not sent'
        : 'Draft · not sent';

  return (
    <section
      className={`email-card compose ${state.status}`}
      aria-label="Email draft"
    >
      <header className="email-card-header">
        <span className="email-card-icon">
          <Mail size={15} />
        </span>
        <div className="email-card-title">
          <strong>Email</strong>
          <small>{statusText}</small>
        </div>
        <button
          type="button"
          className="email-send-button"
          onClick={() => void send()}
          disabled={!canSend}
          title={sendBlockedReason ?? 'Send email'}
          aria-label="Send email"
        >
          {state.status === 'sending' ? (
            <LoaderCircle size={15} className="email-spinner" />
          ) : (
            <Send size={15} />
          )}
        </button>
      </header>

      <RecipientField
        id={`${fieldId}-to`}
        label="To"
        values={state.to}
        disabled={!editable}
        onChange={(to) => commit({ to })}
      />
      <RecipientField
        id={`${fieldId}-cc`}
        label="Cc"
        values={state.cc}
        disabled={!editable}
        onChange={(cc) => commit({ cc })}
      />

      <div className="email-field">
        <label htmlFor={`${fieldId}-subject`}>Subject</label>
        <input
          id={`${fieldId}-subject`}
          type="text"
          value={state.subject}
          disabled={!editable}
          maxLength={255}
          onChange={(event) => commit({ subject: event.target.value })}
        />
      </div>

      <textarea
        className="email-body"
        aria-label="Email body"
        value={state.body}
        disabled={!editable}
        rows={Math.min(14, Math.max(4, state.body.split('\n').length))}
        onChange={(event) => commit({ body: event.target.value })}
      />

      {(state.attachmentNames.length > 0 ||
        state.driveAttachments.length > 0) && (
        <ul className="email-attachments" aria-label="Attachments">
          {state.attachmentNames.map((name) => (
            <li key={`chat-${name}`} className="email-attachment-chip">
              <Paperclip size={12} />
              <span title={name}>{name}</span>
              {editable && (
                <button
                  type="button"
                  aria-label={`Remove attachment ${name}`}
                  onClick={() =>
                    commit({
                      attachmentNames: state.attachmentNames.filter(
                        (item) => item !== name,
                      ),
                    })
                  }
                >
                  <X size={11} />
                </button>
              )}
            </li>
          ))}
          {state.driveAttachments.map((attachment) => (
            <li key={attachment.id} className="email-attachment-chip">
              <Paperclip size={12} />
              <span
                title={`Google Drive · ${attachment.mimeType} · ${formatFileSize(attachment.sizeBytes)}`}
              >
                {attachment.name}
              </span>
              <small className="email-attachment-size">
                {formatFileSize(attachment.sizeBytes)}
              </small>
              {editable && (
                <button
                  type="button"
                  aria-label={`Remove attachment ${attachment.name}`}
                  onClick={() =>
                    commit({
                      driveAttachments: state.driveAttachments.filter(
                        (item) => item.id !== attachment.id,
                      ),
                    })
                  }
                >
                  <X size={11} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {state.error && (
        <p className="email-card-error" role="alert">
          <CircleX size={13} />
          <span>{state.error}</span>
        </p>
      )}
    </section>
  );
}

function RecipientField({
  id,
  label,
  values,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  values: string[];
  disabled: boolean;
  onChange: (values: string[]) => void;
}) {
  const [input, setInput] = useState('');
  const [invalid, setInvalid] = useState(false);

  function addInput() {
    const address = input.trim();
    if (!address) return;
    if (!isEmailAddressInputValid(address)) {
      setInvalid(true);
      return;
    }
    if (
      !values.some((value) => value.toLowerCase() === address.toLowerCase())
    ) {
      onChange([...values, address]);
    }
    setInput('');
    setInvalid(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addInput();
    } else if (event.key === 'Backspace' && !input && values.length > 0) {
      onChange(values.slice(0, -1));
    }
  }

  return (
    <div className="email-field email-recipients">
      <label htmlFor={id}>{label}</label>
      <div className={`email-recipient-box${invalid ? ' invalid' : ''}`}>
        {values.map((value) => (
          <span className="email-chip" key={value}>
            {value}
            {!disabled && (
              <button
                type="button"
                aria-label={`Remove ${value}`}
                onClick={() =>
                  onChange(values.filter((item) => item !== value))
                }
              >
                <X size={11} />
              </button>
            )}
          </span>
        ))}
        {!disabled && (
          <input
            id={id}
            type="email"
            value={input}
            placeholder={values.length === 0 ? 'name@example.com' : ''}
            onChange={(event) => {
              setInput(event.target.value);
              setInvalid(false);
            }}
            onKeyDown={handleKeyDown}
            onBlur={addInput}
            aria-invalid={invalid}
          />
        )}
      </div>
    </div>
  );
}

function EmailSentCard({ state }: { state: EmailCardState }) {
  const [expanded, setExpanded] = useState(
    () => getEmailAutoCollapseDelay(state.sentAt, Date.now()) > 0,
  );
  const [manuallyToggled, setManuallyToggled] = useState(false);

  useEffect(() => {
    if (!expanded || manuallyToggled) return;
    const delay = getEmailAutoCollapseDelay(state.sentAt, Date.now());
    if (delay === 0) {
      setExpanded(false);
      return;
    }
    const timer = window.setTimeout(() => setExpanded(false), delay);
    return () => window.clearTimeout(timer);
  }, [expanded, manuallyToggled, state.sentAt]);

  const recipients = state.to.join(', ');
  const attachmentNames = [
    ...state.attachmentNames,
    ...state.driveAttachments.map((attachment) => attachment.name),
  ];
  const attachmentCount = attachmentNames.length;

  return (
    <section
      className={`email-card sent${expanded ? ' expanded' : ''}`}
      aria-label="Sent email"
    >
      <header className="email-card-header">
        <span className="email-card-icon success">
          <Check size={15} />
        </span>
        <div className="email-card-title">
          <strong>Email sent</strong>
          <small title={recipients}>To {recipients}</small>
        </div>
        <button
          type="button"
          className="email-expand-button"
          aria-expanded={expanded}
          aria-label={expanded ? 'Collapse email' : 'Expand email'}
          onClick={() => {
            setManuallyToggled(true);
            setExpanded((value) => !value);
          }}
        >
          {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
      </header>
      <div className="email-card-summary">
        <span className="email-card-subject" title={state.subject}>
          {state.subject || '(No subject)'}
        </span>
        {attachmentCount > 0 && (
          <span className="email-card-attachment-count">
            <Paperclip size={12} />
            {attachmentCount}{' '}
            {attachmentCount === 1 ? 'attachment' : 'attachments'}
          </span>
        )}
      </div>
      {expanded && (
        <dl className="email-card-details">
          <dt>To</dt>
          <dd>{state.to.join(', ')}</dd>
          {state.cc.length > 0 && (
            <>
              <dt>Cc</dt>
              <dd>{state.cc.join(', ')}</dd>
            </>
          )}
          <dt>Subject</dt>
          <dd>{state.subject || '(No subject)'}</dd>
          {attachmentCount > 0 && (
            <>
              <dt>Attachments</dt>
              <dd>{attachmentNames.join(', ')}</dd>
            </>
          )}
          <dt>Body</dt>
          <dd className="email-card-body">{state.body}</dd>
        </dl>
      )}
    </section>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_024 * 1_024) return `${(bytes / 1_024).toFixed(0)} KB`;
  return `${(bytes / (1_024 * 1_024)).toFixed(1)} MB`;
}

function formatSendError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message
      .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      .slice(0, 500) || 'The email could not be sent.'
  );
}
