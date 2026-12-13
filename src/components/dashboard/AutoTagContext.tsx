'use client'

import { createContext, useContext, type ReactNode } from 'react'

// Whether the redirect stamps default utm tags (SHORTLINK_AUTOTAG). The switch
// is a server-only variable, which a client component cannot read: the
// dashboard layout reads it on the server and hands it down here, so the
// tagging preview in Create and Edit Link says what the redirect will do.
// Outside the dashboard (the static home page) there is no provider and the
// preview assumes tagging is on, the default.
const AutoTagContext = createContext(true)

export function AutoTagProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return <AutoTagContext.Provider value={enabled}>{children}</AutoTagContext.Provider>
}

export function useAutoTag(): boolean {
  return useContext(AutoTagContext)
}
