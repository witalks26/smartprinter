import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router'
import { Forgot, Reset, SignIn, SignUp } from './agent/Account'
import './styles.css'
import { Loading } from './ui'

const Panel = lazy(() => import('./agent/Panel'))
const Admin = lazy(() => import('./admin/Admin'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/signup" element={<SignUp />} />
          <Route path="/signin" element={<SignIn />} />
          <Route path="/forgot" element={<Forgot />} />
          <Route path="/reset" element={<Reset />} />
          <Route path="/admin/*" element={<Admin />} />
          <Route path="/*" element={<Panel />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
)
