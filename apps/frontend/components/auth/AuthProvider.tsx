'use client'

import { setTag, setUser } from '@sentry/nextjs'
import { jwtDecode } from 'jwt-decode'
import type { Session } from 'next-auth'
import { SessionProvider } from 'next-auth/react'
import { createContext, useEffect, type ReactNode } from 'react'

export const SessionContext = createContext<Session | null | undefined>(
  undefined
)

interface AuthProviderProps {
  children: ReactNode
  session: Session | null
}

export function AuthProvider({ children, session }: AuthProviderProps) {
  // Attach the signed-in user to Sentry events and bug reports.
  useEffect(() => {
    if (!session) {
      setUser(null)
      setTag('role', undefined)
      return
    }
    // Reading the payload needs no secret; the value is only a label in Sentry.
    const { userId } = jwtDecode<{ userId: number }>(session.token.accessToken)
    setUser({ id: userId, username: session.user.username })
    setTag('role', session.user.role)
  }, [session])

  return (
    <SessionContext.Provider value={session}>
      <SessionProvider basePath="/next-auth/api/auth">
        {children}
      </SessionProvider>
    </SessionContext.Provider>
  )
}
