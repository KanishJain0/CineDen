import { Film, Check } from 'lucide-react'

type CouchMember = { name: string; role: string; you: boolean }

export function MovieNightScene({ members, movie }: { members: CouchMember[]; movie: string }) {
  const remaining = Math.max(0, 3 - members.length)
  return (
    <section className="min-w-0" aria-label="Movie night living room">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="font-display text-xl font-bold">The usual suspects</h2>
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {remaining} {remaining === 1 ? 'spot' : 'spots'} left on the sofa
        </span>
      </div>
      <div className="movie-night-scene">
        <div className="night-tv cinema-theme bg-secondary text-foreground">
          <div className="night-tv-screen flex flex-col items-center justify-center gap-2 rounded-md border border-border bg-background px-5 py-5 text-center">
            <Film className="size-6 text-primary" aria-hidden="true" />
            <p className="font-hand text-2xl text-primary">Tonight's screening</p>
            <p className="max-w-full break-words font-display text-sm font-bold sm:text-base">{movie}</p>
            <span className="mt-1 flex items-center gap-2 text-[10px] text-muted-foreground">
              <span className="size-1.5 rounded-full bg-ok" /> Ready when you are
            </span>
          </div>
          <span className="mx-auto mt-2 block size-1.5 rounded-full bg-ok" />
        </div>
        <svg
          viewBox="0 0 600 280"
          className="night-sofa w-full"
          role="img"
          aria-label={`Three-seat sofa, ${members.length} ${members.length === 1 ? 'person' : 'people'} settled in and ${remaining} empty spots`}
        >
          <ellipse cx="300" cy="250" rx="282" ry="21" className="sofa-rug" />
          <path d="M72 208 L66 244 M528 208 L534 244" className="sofa-outline" strokeWidth="12" />
          <rect x="49" y="52" width="502" height="155" rx="42" className="sofa-back sofa-outline" strokeWidth="4" />
          {[0, 1, 2].map((index) => (
            <g key={index} transform={`translate(${86 + index * 146} 0)`}>
              <rect x="0" y="70" width="136" height="112" rx="21" className="sofa-cushion sofa-outline" strokeWidth="2" />
              <rect x="0" y="169" width="136" height="37" rx="14" className="sofa-cushion sofa-outline" strokeWidth="2" />
              {members[index] ? (
                <g className="sofa-person">
                  <path d="M45 94 Q66 82 89 96 L101 163 Q70 174 35 160 Z" className={index === 0 ? 'person-shirt' : 'person-blanket'} />
                  <path d="M47 106 Q27 119 25 147 M87 104 Q101 118 113 131" className="person-limb sofa-outline" strokeWidth="13" strokeLinecap="round" />
                  <path d="M43 159 Q42 187 52 210 M83 159 Q86 188 94 211" className="sofa-outline" strokeWidth="17" strokeLinecap="round" />
                  <path d="M50 211 L36 218 M94 211 L111 215" className="person-socks" strokeWidth="13" strokeLinecap="round" />
                  <circle cx="68" cy="70" r="26" className="person-face sofa-outline" strokeWidth="2" />
                  <path d="M42 65 Q39 32 67 37 Q96 36 95 64 Q82 57 72 49 Q61 61 42 65" className="person-hair" />
                  <path d="M55 70 l3 0 M77 70 l3 0 M62 81 Q68 87 75 80" className="sofa-outline" strokeWidth="2.5" strokeLinecap="round" fill="none" />
                  <g className="person-popcorn">
                    <path d="M58 119 L84 119 L79 151 L63 151 Z" className="person-shirt" />
                    <path d="M66 122 L68 148 M76 122 L75 148" className="person-socks" strokeWidth="3" />
                    <path d="M57 119 Q53 108 62 108 Q62 99 70 104 Q80 99 82 109 Q91 107 87 119 Z" className="person-face" />
                  </g>
                </g>
              ) : (
                <g className="empty-sofa-spot">
                  <rect x="45" y="105" width="46" height="43" rx="9" transform="rotate(-10 68 126)" className="sofa-pillow sofa-outline" strokeWidth="2" />
                  <path d="M58 125 L76 125 M67 116 L67 134" className="sofa-outline" strokeWidth="2" strokeLinecap="round" />
                </g>
              )}
            </g>
          ))}
          <rect x="24" y="116" width="46" height="101" rx="21" className="sofa-back sofa-outline" strokeWidth="4" />
          <rect x="530" y="116" width="46" height="101" rx="21" className="sofa-back sofa-outline" strokeWidth="4" />
          <path d="M63 216 Q300 230 537 216" className="sofa-outline" strokeWidth="4" fill="none" />
        </svg>
        <div className="sofa-names grid grid-cols-3 gap-2 px-[14%] text-center" aria-live="polite">
          {[0, 1, 2].map((index) => {
            const member = members[index]
            return (
              <div key={index} className="min-w-0">
                <p className="truncate font-display text-sm font-bold" title={member?.name}>
                  {member ? member.name : 'Dibs?'}
                </p>
                <p className="mt-1 flex items-center justify-center gap-1 text-[10px] text-muted-foreground">
                  {member ? (
                    <>
                      <Check className="size-3 shrink-0 text-ok" />
                      <span>{member.you ? 'you · settled in' : 'settled in'}</span>
                    </>
                  ) : (
                    "Seat's open"
                  )}
                </p>
                {member?.role && <p className="mt-1 text-[10px] text-muted-foreground">{member.role}</p>}
              </div>
            )
          })}
        </div>
      </div>
      <p className="mt-5 text-center font-hand text-2xl text-muted-foreground">different places. same couch.</p>
    </section>
  )
}
