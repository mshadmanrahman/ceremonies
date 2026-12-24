import type { Metadata } from "next";
import { ToolPage } from "@/components/marketing/tool-page";
import { roomCode } from "@/lib/room-code";

// Every visitor needs a room of their own, so this page is never prerendered.
export const dynamic = "force-dynamic";

const PATH = "/retrospective-tool";
const DESCRIPTION =
  "Run a sprint retrospective online for free. Open a room, share the link, and your team joins with a name. Anonymous cards, voting, a timer and action items. No signup.";

export const metadata: Metadata = {
  title: "Free Online Retrospective Tool, No Signup",
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  openGraph: {
    type: "website",
    url: PATH,
    siteName: "Ceremonies",
    title: "Free online retrospective tool, no signup",
    description: DESCRIPTION,
    images: ["/og-home.png"],
  },
};

export default function RetrospectiveToolPage() {
  return (
    <ToolPage
      content={{
        path: PATH,
        title: "A free online retro tool, no signup",
        intro:
          "Open a room, send the link, and run your sprint retrospective. Everyone writes in private, votes on what matters, and leaves with action items that have a name next to them.",
        start: { label: "Run a retro", href: `/retro/${roomCode()}` },
        startNote: "Free. Nothing to install.",
        stepsTitle: "How the retro runs",
        steps: [
          {
            title: "Write",
            text: "Everyone adds Happy, Sad or Confused cards. The cards show up without names.",
          },
          {
            title: "Group and label",
            text: "Drag similar cards together on a shared board, then give each group a name.",
          },
          {
            title: "Vote",
            text: "Each person gets three anonymous votes to spend on the groups they care about.",
          },
          {
            title: "Discuss and act",
            text: "Topics come up in order of votes, with a timer. Add action items as you talk, and copy the summary when you close.",
          },
        ],
        sections: [
          {
            title: "Who can see what you wrote",
            paragraphs: [
              "Your teammates see the card and never the author. The facilitator doesn't get a special view either. While people write, the room shows that someone is typing, without saying who.",
              "The order is fixed on purpose. When people write before anyone speaks, the first loud opinion can't steer the rest of the room.",
            ],
          },
          {
            title: "Last sprint's promises come back",
            paragraphs: [
              "Most retros produce a list that nobody opens again. If you save your team with a free account, the next retro starts with the action items from the last one, and the team marks what got done. We call it The Haunting.",
            ],
          },
          {
            title: "Retro tool or whiteboard?",
            paragraphs: [
              "Miro, Mural and FigJam give you an empty canvas, which is great for workshops and diagrams. You then set up the template, keep time and move people along yourself. Ceremonies does only the retro, so those steps are already there.",
              "Pick a whiteboard if you want your own format every time. Ceremonies has one format.",
            ],
          },
        ],
        questions: [
          {
            q: "Is it free?",
            a: "Yes. The code is open source under the MIT license, so you can also run it on your own servers.",
          },
          {
            q: "Does anyone need an account?",
            a: "No. You can start a room and close the retro without one. Sign in for free if you want to keep past retros and carry action items over.",
          },
          {
            q: "Does it work on a phone?",
            a: "Yes. Teammates can join, write and vote from a phone browser.",
          },
        ],
        other: {
          text: "Estimating the next sprint too? Planning poker works the same way: one link, no signup.",
          label: "See planning poker",
          href: "/planning-poker",
        },
      }}
    />
  );
}
