'use client'

import { auth } from '@/libs/auth'
import { adminBaseUrl } from '@/libs/constants'
import {
  ApolloClient,
  ApolloLink,
  ApolloProvider,
  InMemoryCache
} from '@apollo/client'
import { setContext } from '@apollo/client/link/context'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import createUploadLink from 'apollo-upload-client/createUploadLink.mjs'
import { useState } from 'react'

interface Props {
  children: React.ReactNode
}

export function ClientApolloProvider({ children }: Props) {
  const [queryClient] = useState(() => new QueryClient())
  const httpLink = createUploadLink({
    uri: adminBaseUrl,
    headers: {
      'Apollo-Require-Preflight': 'true'
    }
  })
  const authLink = setContext(async (_, { headers }) => {
    const session = await auth()
    return {
      headers: {
        ...headers,
        ...(session && { authorization: session.token.accessToken })
      }
    }
  })
  const link = ApolloLink.from([authLink.concat(httpLink)])

  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link,
    defaultContext: {
      fetchOptions: {
        next: { revalidate: 0 }
      }
    }
  })

  return (
    <ApolloProvider client={client}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ApolloProvider>
  )
}
