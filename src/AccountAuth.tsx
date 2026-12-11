import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { User } from '@supabase/supabase-js'
import { supabase } from './lib/supabase'
import { ensureAnonymousSession } from './lib/anonymousAuth'

type AuthStage = 'email' | 'pending' | 'profile'
type AuthMode = 'link' | 'login'
type PendingAction = 'link' | 'login'

const PENDING_EMAIL_LINK_USER_KEY = 'beach-map-pending-email-link-user-id'

function getAuthErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  const normalized = message.toLowerCase()

  if (normalized.includes('manual linking') || normalized.includes('manual_linking')) {
    return 'В Supabase ещё не включена настройка Manual Linking. Включите её в Authentication → Sign In / Providers → User Identity Linking и повторите попытку.'
  }
  if (normalized.includes('already') || normalized.includes('exists') || normalized.includes('identity')) {
    return 'Этот адрес уже может быть связан с другой учётной записью. Если у вас уже есть аккаунт, выберите «Войти по email», а не привязку.'
  }
  if (normalized.includes('token') || normalized.includes('otp') || normalized.includes('code verifier')) {
    return 'Не удалось обработать ссылку. Откройте последнее письмо в том же браузере, где запрашивали вход, или запросите новое письмо.'
  }
  return message || 'Не удалось выполнить действие. Попробуйте ещё раз.'
}

function getPendingUserId() {
  try {
    return window.sessionStorage.getItem(PENDING_EMAIL_LINK_USER_KEY)
  } catch {
    return null
  }
}

function clearPendingUserId() {
  try {
    window.sessionStorage.removeItem(PENDING_EMAIL_LINK_USER_KEY)
  } catch {
    // Session storage may be unavailable in restricted browser contexts.
  }
}

export default function AccountAuth() {
  const [user, setUser] = useState<User | null>(null)
  const [isOpen, setIsOpen] = useState(false)
  const [stage, setStage] = useState<AuthStage>('email')
  const [mode, setMode] = useState<AuthMode>('link')
  const [pendingAction, setPendingAction] = useState<PendingAction>('link')
  const [email, setEmail] = useState('')
  const [displayName, setDisplayName] = useState('Пользователь')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [messageIsError, setMessageIsError] = useState(false)
  const [profileLoaded, setProfileLoaded] = useState(false)

  useEffect(() => {
    let active = true

    const applyAuthUser = (nextUser: User | null) => {
      if (!active) return
      setUser(nextUser)

      if (!nextUser || nextUser.is_anonymous) {
        const pendingUserId = getPendingUserId()
        if (pendingUserId && nextUser?.id === pendingUserId) {
          setStage('pending')
          setPendingAction('link')
          setMessage('Письмо отправлено. Откройте ссылку из письма в этом же браузере. После подтверждения учётная запись обновится автоматически.')
          setMessageIsError(false)
        }
        return
      }

      const pendingUserId = getPendingUserId()
      if (pendingUserId) {
        if (pendingUserId === nextUser.id) {
          clearPendingUserId()
          setStage('profile')
          setMessage('Email подтверждён. Прежняя учётная запись сохранена — ваши отчёты остаются привязаны к ней.')
          setMessageIsError(false)
          setProfileLoaded(false)
        } else {
          setStage('profile')
          setMessage('Внимание: после подтверждения обнаружена другая учётная запись. Проверьте её перед продолжением. Автоматическое объединение аккаунтов не выполнялось.')
          setMessageIsError(true)
        }
      } else {
        // A successful email sign-in restores the existing account and its original UUID.
        setStage('profile')
        setMode('link')
        setMessage('Вы вошли в существующую учётную запись.')
        setMessageIsError(false)
        setProfileLoaded(false)
      }
    }

    void supabase.auth.getUser().then(({ data, error }) => {
      if (!active) return
      if (error) {
        console.error('Не удалось получить пользователя:', error)
        return
      }
      applyAuthUser(data.user)
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      applyAuthUser(session?.user ?? null)
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!isOpen || !user || user.is_anonymous) return
    let active = true
    void supabase
      .from('user_profiles')
      .select('display_name')
      .eq('user_id', user.id)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return
        if (error) {
          console.error('Не удалось загрузить профиль:', error)
          setMessage('Не удалось загрузить имя профиля. Его можно указать и сохранить заново.')
          setMessageIsError(true)
        } else if (data?.display_name) {
          setDisplayName(data.display_name)
        }
        setProfileLoaded(true)
      })
    return () => { active = false }
  }, [isOpen, user?.id, user?.is_anonymous])

  const showError = (error: unknown) => {
    setMessage(getAuthErrorMessage(error))
    setMessageIsError(true)
  }

  async function requestEmailLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const normalizedEmail = email.trim().toLowerCase()
    if (!normalizedEmail) return

    setBusy(true)
    setMessage('')
    setMessageIsError(false)
    try {
      const { data: { user: currentUser }, error: userError } = await supabase.auth.getUser()
      if (userError) throw userError
      if (!currentUser) throw new Error('Не найдена текущая сессия. Обновите страницу и попробуйте ещё раз.')
      if (!currentUser.is_anonymous) {
        setUser(currentUser)
        setStage('profile')
        setMessage('Email уже привязан к этой учётной записи.')
        return
      }

      try {
        window.sessionStorage.setItem(PENDING_EMAIL_LINK_USER_KEY, currentUser.id)
      } catch {
        throw new Error('Браузер заблокировал временное хранилище. Разрешите хранение данных сайта и повторите попытку.')
      }

      const { error } = await supabase.auth.updateUser(
        { email: normalizedEmail },
        { emailRedirectTo: window.location.origin },
      )
      if (error) {
        clearPendingUserId()
        throw error
      }

      setEmail(normalizedEmail)
      setPendingAction('link')
      setStage('pending')
      setMessage('Письмо отправлено. Откройте ссылку из письма в этом же браузере. После подтверждения вернитесь на Beach Map — статус обновится автоматически.')
      setMessageIsError(false)
    } catch (error) {
      showError(error)
    } finally {
      setBusy(false)
    }
  }

  async function requestLoginLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const normalizedEmail = email.trim().toLowerCase()
    if (!normalizedEmail) return

    setBusy(true)
    setMessage('')
    setMessageIsError(false)
    try {
      // Do not create a new account here: this flow is only for restoring an existing one.
      const { error } = await supabase.auth.signInWithOtp({
        email: normalizedEmail,
        options: {
          shouldCreateUser: false,
          emailRedirectTo: window.location.origin,
        },
      })
      if (error) throw error

      setEmail(normalizedEmail)
      setPendingAction('login')
      setStage('pending')
      setMessage('Если этот email зарегистрирован, мы отправили письмо для входа. Откройте ссылку в этом же браузере, где запросили её.')
      setMessageIsError(false)
    } catch (error) {
      showError(error)
    } finally {
      setBusy(false)
    }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!user || user.is_anonymous) return
    const name = displayName.trim()
    if (!name || name.length > 40) {
      setMessage('Имя должно содержать от 1 до 40 символов.')
      setMessageIsError(true)
      return
    }

    setBusy(true)
    setMessage('')
    setMessageIsError(false)
    try {
      // UPDATE only the editable column. The database intentionally does not
      // grant clients permission to change user_id on an existing profile.
      const { data: existingProfile, error: updateError } = await supabase
        .from('user_profiles')
        .update({ display_name: name })
        .eq('user_id', user.id)
        .select('user_id')
        .maybeSingle()
      if (updateError) throw updateError

      // Create the profile only when it does not exist yet.
      if (!existingProfile) {
        const { error: insertError } = await supabase
          .from('user_profiles')
          .insert({ user_id: user.id, display_name: name })
        if (insertError) throw insertError
      }
      setDisplayName(name)
      setMessage('Имя профиля сохранено.')
    } catch (error) {
      showError(error)
    } finally {
      setBusy(false)
    }
  }

  async function logOut() {
    setBusy(true)
    setMessage('')
    setMessageIsError(false)
    try {
      // Завершаем только локальную сессию этого браузера и возвращаем карту
      // в анонимный режим, не затрагивая аккаунт и данные пользователя.
      const { error } = await supabase.auth.signOut({ scope: 'local' })
      if (error) throw error
      await ensureAnonymousSession()
      clearPendingUserId()
      setEmail('')
      setDisplayName('Пользователь')
      setStage('email')
      setMode('link')
      setProfileLoaded(false)
      setMessage('Вы вышли из аккаунта. Карта снова доступна в анонимном режиме.')
      setMessageIsError(false)
    } catch (error) {
      showError(error)
    } finally {
      setBusy(false)
    }
  }

  function closeModal() {
    if (busy) return
    setIsOpen(false)
    setMessage('')
  }

  const isRegistered = !!user && !user.is_anonymous

  return (
    <>
      <button
        type="button"
        className="account-auth-trigger"
        aria-label={isRegistered ? 'Открыть профиль' : 'Войти или зарегистрироваться'}
        title={isRegistered ? 'Профиль' : 'Войти или зарегистрироваться'}
        onClick={() => {
          setIsOpen(true)
          setMessage('')
          setMessageIsError(false)
          if (isRegistered) setStage('profile')
          else if (getPendingUserId()) setStage('pending')
          else {
            setStage('email')
            setMode('link')
          }
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="8" r="3.5" />
          <path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" />
        </svg>
        {isRegistered && <span className="account-auth-indicator" />}
      </button>

      {isOpen && (
        <div className="account-auth-backdrop" role="presentation" onMouseDown={event => {
          if (event.target === event.currentTarget) closeModal()
        }}>
          <section className="account-auth-dialog" role="dialog" aria-modal="true" aria-labelledby="account-auth-title">
            <button type="button" className="account-auth-close" aria-label="Закрыть" onClick={closeModal}>×</button>
            <div className="account-auth-mark" aria-hidden="true">
              <svg viewBox="0 0 40 40" fill="none">
                <path d="M5 22c5-5 9-5 14 0s9 5 16 0" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
                <path d="M5 29c5-5 9-5 14 0s9 5 16 0" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" opacity=".55" />
              </svg>
            </div>
            <h2 id="account-auth-title">{isRegistered ? 'Ваш профиль' : 'Войти или зарегистрироваться'}</h2>

            {isRegistered ? (
              <>
                <p className="account-auth-description">Email подтверждён: <strong>{user.email}</strong></p>
                <form className="account-auth-form" onSubmit={saveProfile}>
                  <label htmlFor="account-display-name">Имя или псевдоним</label>
                  <input
                    id="account-display-name"
                    value={displayName}
                    onChange={event => setDisplayName(event.target.value)}
                    maxLength={40}
                    minLength={1}
                    autoComplete="nickname"
                    disabled={busy || !profileLoaded}
                  />
                  <button type="submit" disabled={busy || !profileLoaded}>{busy ? 'Сохраняем…' : 'Сохранить имя'}</button>
                </form>
                <button type="button" className="account-auth-text-button" onClick={() => void logOut()} disabled={busy}>
                  {busy ? 'Выходим…' : 'Выйти из аккаунта'}
                </button>
              </>
            ) : stage === 'email' && mode === 'link' ? (
              <>
                <p className="account-auth-description">Привяжите email к текущей сессии. Это сохранит ваши отчёты и будущие публикации, даже если вы потеряете данные браузера.</p>
                <form className="account-auth-form" onSubmit={requestEmailLink}>
                  <label htmlFor="account-email">Электронная почта</label>
                  <input
                    id="account-email"
                    type="email"
                    value={email}
                    onChange={event => setEmail(event.target.value)}
                    placeholder="name@example.com"
                    autoComplete="email"
                    required
                    disabled={busy}
                  />
                  <button type="submit" disabled={busy || !email.trim()}>{busy ? 'Отправляем…' : 'Привязать email'}</button>
                </form>
                <button type="button" className="account-auth-text-button" onClick={() => { setMode('login'); setMessage(''); setMessageIsError(false) }} disabled={busy}>Уже есть аккаунт? Войти по email</button>
                <p className="account-auth-footnote">Регистрация необязательна для просмотра карты и отправки обычных отчётов о состоянии пляжа.</p>
              </>
            ) : stage === 'email' && mode === 'login' ? (
              <>
                <p className="account-auth-description">Введите email, который вы ранее привязали к Beach Map. Мы отправим ссылку для входа в существующий аккаунт.</p>
                <form className="account-auth-form" onSubmit={requestLoginLink}>
                  <label htmlFor="account-login-email">Электронная почта</label>
                  <input
                    id="account-login-email"
                    type="email"
                    value={email}
                    onChange={event => setEmail(event.target.value)}
                    placeholder="name@example.com"
                    autoComplete="email"
                    required
                    disabled={busy}
                  />
                  <button type="submit" disabled={busy || !email.trim()}>{busy ? 'Отправляем…' : 'Отправить ссылку для входа'}</button>
                </form>
                <button type="button" className="account-auth-text-button" onClick={() => { setMode('link'); setMessage(''); setMessageIsError(false) }} disabled={busy}>Нет аккаунта? Привязать email</button>
              </>
            ) : (
              <>
                <p className="account-auth-description">{pendingAction === 'login' ? 'Если этот email зарегистрирован, письмо для входа отправлено на' : 'Письмо со ссылкой подтверждения отправлено на'} <strong>{email || 'указанный адрес'}</strong>.</p>
                <div className="account-auth-pending">
                  <p>{pendingAction === 'login' ? 'Откройте письмо и перейдите по ссылке в том же браузере, где запросили вход.' : 'Откройте письмо и перейдите по ссылке подтверждения в этом же браузере, где открыта карта Beach Map.'}</p>
                  <p>{pendingAction === 'login' ? 'После перехода вы войдёте в прежнюю учётную запись со всеми её данными.' : 'После перехода приложение проверит подтверждение. Закрывать эту вкладку не нужно.'}</p>
                </div>
                <button type="button" className="account-auth-text-button" onClick={() => { setStage('email'); setEmail(''); setMessage(''); setMode(pendingAction) }} disabled={busy}>Изменить email</button>
              </>
            )}

            {message && <p className={messageIsError ? 'account-auth-message is-error' : 'account-auth-message'} role="status">{message}</p>}
          </section>
        </div>
      )}
    </>
  )
}
