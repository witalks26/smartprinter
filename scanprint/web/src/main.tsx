import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { StatusPage } from './customer/StatusPage'
import { UploadPage } from './customer/UploadPage'
import './styles.css'
import { Loading, NotFound } from './ui'

// Customers on slow phones never download the shop or admin code.
const account = () => import('./shop/Account')
const SignUp = lazy(() => account().then((m) => ({ default: m.SignUp })))
const SignIn = lazy(() => account().then((m) => ({ default: m.SignIn })))
const Forgot = lazy(() => account().then((m) => ({ default: m.Forgot })))
const Reset = lazy(() => account().then((m) => ({ default: m.Reset })))
const Dashboard = lazy(() => import('./shop/Dashboard'))
const Admin = lazy(() => import('./admin/Admin'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/s/:slug" element={<UploadPage />} />
          <Route path="/o/:token" element={<StatusPage />} />
          <Route path="/signup" element={<SignUp />} />
          <Route path="/signin" element={<SignIn />} />
          <Route path="/forgot" element={<Forgot />} />
          <Route path="/reset" element={<Reset />} />
          <Route path="/dashboard/*" element={<Dashboard />} />
          <Route path="/admin/*" element={<Admin />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
)
