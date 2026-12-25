import type { Provider } from '@prisma/client'

export interface GithubUser extends Express.User {
  githubId: string
  username: string
  email: string
}

export interface KakaoUser extends Express.User {
  kakaoId: string
}

export interface OAuthTokenMetadata {
  accessToken?: string | null
  refreshToken?: string | null
  idToken?: string | null
  tokenType?: string | null
  scope?: string | null
  accessTokenExpiresTime?: Date | null
  refreshTokenExpiresTime?: Date | null
}

export interface OAuthTokenPayload extends OAuthTokenMetadata {
  oauthId: string
  provider: Provider
}
