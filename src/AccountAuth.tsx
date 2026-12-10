import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { User } from '@supabase/supabase-js'
import { supabase } from './lib/supabase'

type AuthStage = 'email' | 'otp' | 'profile'

function getAuthErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  const normalized = message.toLowerCase()

  if (normalized.includes('already') || normalized.includes('exists') || normalized.includes('identity')) {
    return 'Этот адрес не удалось привязать к текущей учётной записи. Возможно, он уже используется в другом аккаунте. Автоматического объединения аккаунтов нет.'
  }
  if (normalized.includes('manual linking') || normalized.includes('manual_linking')) {
    return 'В Supabase ещё не включена настройка Manual Linking. Включите её в Authentication → Sign In / Providers → User Identity Linking и повторите попытку.'
  }
  if (normalized.includes('token') || normalized.includes('otp')) {
    return 'Код не подошёл или срок его действия истёк. Проверьте письмо и попробуйте ещё раз.'
  }
  return message || 'Не удалось выполнить действие. Попробуйте ещё раз.'
}

export default function AccountAuth() {
  const [user, setUser] = useState<User | null>(null)
  const [isOpen, setIsOpen] = useState(false)
  const [stage, setStage] = useState<AuthStage>('email')
  const [email, setEmail] = useState('')
  const [otp, setOtp] = useState('')
  const [displayName, setDisplayName] = useState('Пользователь')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [messageIsError, setMessageIsError] = useState(false)
  const [profileLoaded, setProfileLoaded] = useState(false)

  useEffect(() => {
    let active = true
    void supabase.auth.getUser().then(({ data, error }) => {
      if (!active) return
      if (error) {
        console.error('Не удалось получить пользователя:', error)
        return
      }
      setUser(data.user)
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null)
      if (session?.user && !session.user.is_anonymous) {
        setStage('profile')
      }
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

      const { error } = await supabase.auth.updateUser(
        { email: normalizedEmail },
        { emailRedirectTo: window.location.origin },
      )
      if (error) throw error

      setEmail(normalizedEmail)
      setStage('otp')
      setMessage('Письмо отправлено. Введите код из письма. Если вместо кода пришла ссылка, откройте её — адрес подтвердится автоматически.')
    } catch (error) {
      showError(error)
    } finally {
      setBusy(false)
    }
  }

  async function verifyEmailCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const token = otp.replace(/\s/g, '')
    if (!/^\d{6}$/.test(token)) {
      setMessage('Введите шестизначный код из письма.')
      setMessageIsError(true)
      return
    }

    setBusy(true)
    setMessage('')
    setMessageIsError(false)
    try {
      const { data: before, error: beforeError } = await supabase.auth.getUser()
      if (beforeError) throw beforeError
      if (!before.user?.is_anonymous) {
        throw new Error('Текущая сессия уже изменилась. Обновите страницу и проверьте состояние аккаунта.')
      }
      const originalUserId = before.user.id

      const { data, error } = await supabase.auth.verifyOtp({
        email,
        token,
        type: 'email_change',
      })
      if (error) throw error
      if (!data.user || data.user.id !== originalUserId || data.user.is_anonymous) {
        throw new Error('Supabase вернул другую учётную запись. Привязка остановлена, автоматическое объединение не выполнялось.')
      }

      setUser(data.user)
      setStage('profile')
      setProfileLoaded(false)
      setMessage('Email подтверждён. Учётная запись сохранена, ваши прежние отчёты остаются привязаны к ней.')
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
      const { error } = await supabase.from('user_profiles').upsert({
        user_id: user.id,
        display_name: name,
      }, { onConflict: 'user_id' })
      if (error) throw error
      setDisplayName(name)
      setMessage('Имя профиля сохранено.')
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
          else setStage('email')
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
              </>
            ) : stage === 'email' ? (
              <>
                <p className="account-auth-description">Укажите email. Мы привяжем его к текущей сессии, не создавая новый аккаунт.</p>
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
                  <button type="submit" disabled={busy || !email.trim()}>{busy ? 'Отправляем…' : 'Получить код на почту'}</button>
                </form>
                <p className="account-auth-footnote">Регистрация необязательна для просмотра карты и отправки обычных отчётов о состоянии пляжа.</p>
              </>
            ) : (
              <>
                <p className="account-auth-description">Введите шестизначный код, отправленный на <strong>{email}</strong>.</p>
                <form className="account-auth-form" onSubmit={verifyEmailCode}>
                  <label htmlFor="account-email-otp">Код из письма</label>
                  <input
                    id="account-email-otp"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={otp}
                    onChange={event => setOtp(event.target.value.replace(/[^\d]/g, '').slice(0, 6))}
                    placeholder="000000"
                    maxLength={6}
                    required
                    disabled={busy}
                  />
                  <button type="submit" disabled={busy || otp.length !== 6}>{busy ? 'Проверяем…' : 'Подтвердить email'}</button>
                </form>
                <button type="button" className="account-auth-text-button" onClick={() => { setStage('email'); setOtp(''); setMessage('') }} disabled={busy}>Изменить email</button>
              </>
            )}

            {message && <p className={messageIsError ? 'account-auth-message is-error' : 'account-auth-message'} role="status">{message}</p>}
          </section>
        </div>
      )}
    </>
  )
}
