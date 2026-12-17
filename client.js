window.__ModuleLoader__.load({
  id: 'dsh-sessionzero',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useRef, useState, useSyncExternalStore } = React;
    const NS = 'sessionzero';
    const ROUTE = '/api/sessionzero';

    const dictionaries = {
      en: {
        idle: 'Delete session…',
        title: 'Delete session',
        body: 'Permanently delete “{title}” and all of its local records? This cannot be undone.',
        openWarning: 'This session is open or running. Deleting it will interrupt the current task and close this conversation.',
        archivedWarning: 'This session is archived. It will still be permanently deleted together with its local records.',
        cancel: 'Cancel',
        remove: 'Delete permanently',
        retry: 'Retry deletion',
        busy: 'Deleting…',
        missing: 'The session is no longer stored.',
        stillRunning: 'The session is still running and could not be stopped. Nothing was deleted.',
        flushFailed: 'Could not save the session state before deletion. Nothing was deleted.',
        timeout: 'The delete request timed out. Refresh before retrying.',
        failed: 'Delete failed. Please try again.',
        network: 'The delete request could not reach the host.',
      },
      zh: {
        idle: '删除会话…',
        title: '删除会话',
        body: '永久删除“{title}”及其全部本地记录？此操作不可恢复。',
        openWarning: '该会话当前正在打开或运行；删除会中断当前任务并关闭当前对话。',
        archivedWarning: '该会话已归档；仍会连同其本地记录一并永久删除。',
        cancel: '取消',
        remove: '永久删除',
        retry: '重试删除',
        busy: '删除中…',
        missing: '该会话的本地记录已不存在。',
        stillRunning: '该会话仍在运行且无法停止，未执行删除。',
        flushFailed: '删除前无法保存会话状态，未执行删除。',
        timeout: '删除请求超时，请刷新后再重试。',
        failed: '删除失败，请重试。',
        network: '无法连接到删除服务。',
      },
    };

    function translate(locale, key, params) {
      const snap = locale?.getLocale?.();
      const id = typeof snap === 'string' ? snap : snap?.active;
      const dict = dictionaries[String(id ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en'];
      const value = dict[key] ?? dictionaries.en[key] ?? key;
      return String(value).replace(/\{(\w+)\}/g, (_, name) => String(params?.[name] ?? ''));
    }

    function createDialogStore() {
      let snapshot = { open: false, sessionId: '', title: '' };
      const listeners = new Set();
      const publish = (next) => {
        snapshot = next;
        for (const listener of listeners) listener();
      };
      return {
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        getSnapshot() {
          return snapshot;
        },
        open(sessionId, title, openSession, archived) {
          if (snapshot.busy) return;
          publish({
            open: true,
            sessionId,
            title: title || sessionId,
            openSession: openSession === true,
            archived: archived === true,
            error: '',
            busy: false,
          });
        },
        close(force = false) {
          if (snapshot.busy && !force) return;
          publish({ open: false, sessionId: '', title: '' });
        },
        busy() {
          publish({ ...snapshot, busy: true, error: '' });
        },
        fail(error) {
          publish({ ...snapshot, busy: false, error });
        },
      };
    }

    const dialogStore = createDialogStore();

    function reasonKey(reason) {
      if (reason === 'not-found' || reason === 'no-location') return 'missing';
      if (reason === 'still-running' || reason === 'cancel-failed') return 'stillRunning';
      if (reason === 'flush-failed') return 'flushFailed';
      return 'failed';
    }

    function DeleteMenuItem({
      sessionId,
      displayTitle,
      useMenuOpenState,
      useSessionStatus,
      useSessionRetainInfo,
      useWorkspaces,
      locale,
    }) {
      const [, setMenuOpen] = useMenuOpenState();
      const statuses = useSessionStatus ? useSessionStatus((value) => value) : undefined;
      const retained = useSessionRetainInfo
        ? useSessionRetainInfo((info) => info !== undefined && (
            (info.referenceCount ?? 0) > 0
            || Object.values(info.retainedBy ?? {}).some((count) => count > 0)
          ))
        : false;
      const archivedIds = useWorkspaces ? useWorkspaces((snapshot) => snapshot?.archivedSessionIds) : undefined;
      const status = statuses?.get?.(sessionId);
      const openSession = status?.running === true || retained === true;
      const archived = Array.isArray(archivedIds) && archivedIds.includes(sessionId);

      return h('button', {
        type: 'button',
        role: 'menuitem',
        'aria-label': translate(locale, 'idle') + (displayTitle ? ` ${displayTitle}` : ''),
        onClick: () => {
          setMenuOpen(false);
          dialogStore.open(sessionId, displayTitle, openSession, archived);
        },
        style: {
          width: '100%',
          border: 'none',
          background: 'transparent',
          color: 'var(--dsw-alias-state-error-primary, inherit)',
          padding: '4px 12px',
          borderRadius: '4px',
          fontSize: '13px',
          lineHeight: '1.5',
          textAlign: 'left',
          cursor: 'pointer',
          boxSizing: 'border-box',
        },
      }, translate(locale, 'idle'));
    }

    function DeleteDialog({ locale, refresh }) {
      const state = useSyncExternalStore(dialogStore.subscribe, dialogStore.getSnapshot, dialogStore.getSnapshot);
      const cancelRef = useRef(null);
      const [hover, setHover] = useState(false);
      const t = (key, params) => translate(locale, key, params);

      useEffect(() => {
        if (!state.open) return undefined;
        cancelRef.current?.focus?.();
        const onKey = (event) => {
          if (event.key === 'Escape') dialogStore.close();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [state.open]);

      if (!state.open) return null;

      const run = async () => {
        if (dialogStore.getSnapshot().busy) return;
        dialogStore.busy();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 120000);
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: state.sessionId }),
            credentials: 'same-origin',
            signal: controller.signal,
          });
          const data = await response.json().catch(() => ({}));
          if (response.ok && data.ok === true) {
            dialogStore.close(true);
            void Promise.resolve(refresh?.()).catch(() => {});
            return;
          }
          dialogStore.fail(t(reasonKey(data.reason)));
        } catch (error) {
          if (error?.name === 'AbortError') dialogStore.fail(t('timeout'));
          else dialogStore.fail(t('network') + (error?.message ? ` ${String(error.message)}` : ''));
        } finally {
          clearTimeout(timeout);
        }
      };

      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 10000, display: 'flex',
          alignItems: 'center', justifyContent: 'center',
          background: 'var(--dsw-alias-overlay-scrim, rgba(0,0,0,.45))',
        },
        onMouseDown: (event) => { if (event.target === event.currentTarget) dialogStore.close(); },
      }, h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('title'),
        style: {
          width: 'min(440px, calc(100vw - 32px))',
          background: 'var(--dsw-alias-button-elevated-fill, inherit)',
          color: 'var(--dsw-alias-label-primary, inherit)',
          border: '1px solid var(--dsw-alias-border-l, transparent)',
          borderRadius: '12px',
          padding: '20px',
          boxShadow: '0 12px 40px rgba(0,0,0,.28)',
        },
      },
        h('div', { style: { fontSize: '16px', fontWeight: 600, marginBottom: '8px' } }, t('title')),
        h('div', {
          style: { fontSize: '13px', lineHeight: '20px', color: 'var(--dsw-alias-label-secondary, inherit)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
        }, t('body', { title: state.title })),
        state.openSession ? h('div', {
          role: 'status',
          style: { marginTop: '10px', fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-label-secondary, inherit))' },
        }, t('openWarning')) : null,
        state.archived ? h('div', {
          role: 'status',
          style: { marginTop: '10px', fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary, inherit)' },
        }, t('archivedWarning')) : null,
        state.error ? h('div', {
          role: 'alert',
          style: { marginTop: '10px', fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-state-error-primary, inherit)' },
        }, state.error) : null,
        h('div', {
          style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '18px' },
        },
          h('button', {
            ref: cancelRef,
            type: 'button',
            disabled: state.busy,
            onClick: () => dialogStore.close(),
            style: {
              minWidth: '76px', height: '30px', borderRadius: '8px', cursor: 'pointer',
              border: '1px solid var(--dsw-alias-border-l, transparent)',
              background: 'transparent', color: 'inherit',
              opacity: state.busy ? 0.6 : 1,
            },
          }, t('cancel')),
          h('button', {
            type: 'button',
            disabled: state.busy,
            onClick: () => { void run(); },
            onMouseEnter: () => setHover(true),
            onMouseLeave: () => setHover(false),
            style: {
              minWidth: '92px', height: '30px', borderRadius: '8px', cursor: state.busy ? 'default' : 'pointer',
              border: '1px solid transparent',
              background: hover && !state.busy
                ? 'var(--dsw-alias-state-error-primary-hover, var(--dsw-alias-state-error-primary, transparent))'
                : 'var(--dsw-alias-state-error-primary, transparent)',
              color: 'var(--dsw-alias-label-primary-inverted, inherit)',
              opacity: state.busy ? 0.6 : 1,
            },
          }, state.busy ? t('busy') : state.error ? t('retry') : t('remove')),
        ),
      ));
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        return ctx.effect(() => {
          const locale = ctx.get('locale');
          const sessions = ctx.get('sessions');
          const refresh = async () => {
            if (sessions !== undefined && typeof sessions.refresh === 'function') await sessions.refresh();
          };
          const disposeLocale = locale?.register?.(NS, dictionaries);
          const disposeMenu = ctx.slots.inject('sidebar.workspaces.session.menu.item', () =>
            ctx.slots.register(
              {
                name: 'sidebar.workspaces.session.menu.item',
                id: 'sessionzero',
                order: 950,
                label: () => translate(locale, 'idle'),
              },
              (props) => h(DeleteMenuItem, { ...props, locale }),
            ),
          );
          const disposeOverlay = ctx.slots.inject('shell.overlay', () =>
            ctx.slots.register(
              { name: 'shell.overlay', id: 'sessionzero-dialog', order: 100 },
              () => h(DeleteDialog, { locale, refresh }),
            ),
          );
          // A cold session has no live Session object, so deleting its files does
          // not emit session/disposed. Pull the authoritative list once on load
          // to drop any stale ungrouped rows left by earlier deletes.
          void refresh().catch(() => {});
          return () => {
            disposeMenu?.();
            disposeOverlay?.();
            disposeLocale?.();
          };
        }, 'dsh-sessionzero UI');
      },
    };
  },
});
