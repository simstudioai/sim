import { Heading } from '@/components/ui/heading'
import type { IntegrationFaq } from '@/lib/integrations/seo'
import { serializeJsonLd } from '@/lib/json-ld'

interface FaqProps {
  faqs: readonly IntegrationFaq[]
  url: string
}

/** A visible FAQ and its matching FAQPage structured data, so both always say the same thing. */
export function Faq({ faqs, url }: FaqProps) {
  if (faqs.length === 0) return null
  const structuredData = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(({ question, answer }) => ({
      '@type': 'Question',
      name: question,
      acceptedAnswer: { '@type': 'Answer', text: answer },
    })),
  }
  return (
    <section aria-labelledby='faq'>
      <script
        id={`faq-json-ld-${encodeURIComponent(url)}`}
        type='application/ld+json'
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(structuredData) }}
      />
      <Heading as='h2' id='faq'>
        Frequently asked questions
      </Heading>
      {faqs.map(({ question, answer }) => (
        <div key={question}>
          <Heading as='h3'>{question}</Heading>
          <p className='my-3 text-[var(--docs-text)] text-docs-body'>{answer}</p>
        </div>
      ))}
    </section>
  )
}
