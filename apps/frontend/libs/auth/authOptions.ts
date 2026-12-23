import type { NextAuthOptions, Session, User } from 'next-auth'
import type { JWT } from 'next-auth/jwt'
import CredentialsProvider from 'next-auth/providers/credentials'
import { safeFetcher } from '../utils'
import { authorize } from './authorize'
import { authorizeSocial } from './authorizeSocial'

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'Credentials',
      credentials: {
        username: { label: 'username', type: 'text' },
        password: { label: 'password', type: 'password' }
      },
      authorize
    }),
    CredentialsProvider({
      id: 'social',
      name: 'Social',
      credentials: {
        username: { label: 'username', type: 'text' },
        role: { label: 'role', type: 'text' },
        accessToken: { label: 'accessToken', type: 'text' },
        accessTokenExpires: { label: 'accessTokenExpires', type: 'text' }
      },
      authorize: authorizeSocial
    })
  ],
  session: {
    strategy: 'jwt',
    maxAge: 24 * 60 * 60 // 24 hours
  },
  callbacks: {
    jwt: ({ token, user }: { token: JWT; user?: User }) => {
      if (user) {
        // When user logs in, set token. (Only when user tries to login, user will not be undefined.)
        token.username = user.username
        token.role = user.role
        token.accessToken = user.accessToken
        token.refreshToken = user.refreshToken
        token.accessTokenExpires = user.accessTokenExpires
        token.refreshTokenExpires = user.refreshTokenExpires
      }

      return token
    },
    session: ({ session, token }: { session: Session; token: JWT }) => {
      // When user requests session, then call jwt callback. and then call this callback.
      session.user = {
        username: token.username,
        role: token.role
      }

      session.token = {
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        accessTokenExpires: token.accessTokenExpires,
        refreshTokenExpires: token.refreshTokenExpires
      }

      return session
    }
  },
  events: {
    signOut: async ({ token }: { token: JWT }) => {
      try {
        await safeFetcher.post('auth/logout', {
          headers: {
            Authorization: token.accessToken,
            Cookie: `refresh_token=${token.refreshToken}`
          }
        })
      } catch (error) {
        console.error(error)
      }
    }
  }
}
