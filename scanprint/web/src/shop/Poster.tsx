import { strings } from '../strings'
import { useShop } from './Dashboard'

const t = strings.poster

export function Poster() {
  const { shop } = useShop().me
  return (
    <main className="narrow poster">
      <h1>{t.title}</h1>
      <p>{t.text}</p>
      {/* The slug makes the browser fetch a new picture after the link changes. */}
      <img src={`/api/shop/qr.png?${shop.slug}`} alt={shop.url} width={240} height={240} />
      <p><a href={shop.url}>{shop.url.replace(/^https?:\/\//, '')}</a></p>
      <a className="button primary" href="/api/shop/poster.pdf" download>{t.pdf}</a>
      <a className="button" href="/api/shop/qr.png" download>{t.png}</a>
    </main>
  )
}
