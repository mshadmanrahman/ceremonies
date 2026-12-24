import Link from "next/link";
import { LinkButton } from "@/components/shared/link-button";
import { OwlIcon } from "@/components/shared/icons";
import { ThemeToggle } from "@/components/shared/theme-toggle";

export interface ToolPageContent {
  readonly path: string;
  readonly title: string;
  readonly intro: string;
  readonly start: { readonly label: string; readonly href: string };
  readonly startNote: string;
  readonly stepsTitle: string;
  readonly steps: ReadonlyArray<{ readonly title: string; readonly text: string }>;
  readonly sections: ReadonlyArray<{
    readonly title: string;
    readonly paragraphs: ReadonlyArray<string>;
  }>;
  readonly questions: ReadonlyArray<{ readonly q: string; readonly a: string }>;
  readonly other: { readonly text: string; readonly label: string; readonly href: string };
}

/** One tool explained for someone arriving from search, with a room one click away. */
export function ToolPage({ content }: { readonly content: ToolPageContent }) {
  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <header className="flex items-center justify-between">
        <Link href="/" className="flex items-center gap-1.5">
          <OwlIcon size={28} className="text-primary" />
          <span className="font-display text-lg font-bold tracking-ceremony">
            ceremonies
          </span>
        </Link>
        <ThemeToggle />
      </header>

      <main className="space-y-16 py-14">
        <section className="space-y-6">
          <h1 className="font-display text-4xl tracking-ceremony text-balance sm:text-5xl">
            {content.title}
          </h1>
          <p className="max-w-xl text-lg leading-relaxed text-muted-foreground">
            {content.intro}
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <LinkButton href={content.start.href} size="xl">
              {content.start.label}
            </LinkButton>
            <span className="text-sm text-muted-foreground">{content.startNote}</span>
          </div>
        </section>

        <section>
          <h2 className="font-display text-2xl tracking-ceremony sm:text-3xl">
            {content.stepsTitle}
          </h2>
          <ol className="mt-6 grid gap-4 sm:grid-cols-2">
            {content.steps.map((step, i) => (
              <li
                key={step.title}
                className="rounded-xl border-2 border-border bg-card p-5 shadow-hard"
              >
                <h3 className="font-display text-lg tracking-ceremony">
                  <span className="text-primary">{i + 1}.</span> {step.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  {step.text}
                </p>
              </li>
            ))}
          </ol>
        </section>

        {content.sections.map((section) => (
          <section key={section.title} className="max-w-xl">
            <h2 className="font-display text-2xl tracking-ceremony sm:text-3xl">
              {section.title}
            </h2>
            {section.paragraphs.map((p) => (
              <p key={p} className="mt-4 leading-relaxed text-muted-foreground">
                {p}
              </p>
            ))}
          </section>
        ))}

        <section className="max-w-xl">
          <h2 className="font-display text-2xl tracking-ceremony sm:text-3xl">
            Common questions
          </h2>
          <dl className="mt-6 space-y-6">
            {content.questions.map(({ q, a }) => (
              <div key={q}>
                <dt className="font-bold">{q}</dt>
                <dd className="mt-1.5 leading-relaxed text-muted-foreground">{a}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="rounded-xl border-2 border-border bg-card p-6 shadow-hard">
          <p className="leading-relaxed">{content.other.text}</p>
          <LinkButton href={content.other.href} variant="outline" size="sm" className="mt-4">
            {content.other.label}
          </LinkButton>
        </section>
      </main>

      <footer className="border-t border-border/20 py-6">
        <nav className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground">
          {[
            ["Home", "/"],
            ["Retro tool", "/retrospective-tool"],
            ["Planning poker", "/planning-poker"],
            ["GitHub", "https://github.com/mshadmanrahman/ceremonies"],
            ["Terms", "/terms"],
            ["Privacy", "/privacy"],
          ]
            .filter(([, href]) => href !== content.path)
            .map(([label, href]) => (
              <Link key={href} href={href} className="transition-colors hover:text-foreground">
                {label}
              </Link>
            ))}
        </nav>
      </footer>
    </div>
  );
}
