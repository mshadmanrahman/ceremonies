import type { Metadata } from "next";
import { ToolPage } from "@/components/marketing/tool-page";
import { roomCode } from "@/lib/room-code";

// Every visitor needs a room of their own, so this page is never prerendered.
export const dynamic = "force-dynamic";

const PATH = "/planning-poker";
const DESCRIPTION =
  "Play planning poker online for free. Open a room, share the link, and estimate stories together. Votes stay hidden until the reveal. No signup and nothing to install.";

export const metadata: Metadata = {
  title: "Free Planning Poker Online, No Signup",
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  openGraph: {
    type: "website",
    url: PATH,
    siteName: "Ceremonies",
    title: "Free planning poker online, no signup",
    description: DESCRIPTION,
    images: ["/og-home.png"],
  },
};

export default function PlanningPokerPage() {
  return (
    <ToolPage
      content={{
        path: PATH,
        title: "Free planning poker online, no signup",
        intro:
          "Open a room, send the link, and estimate your backlog together. Everyone picks a card in secret, and all the cards turn over at once.",
        start: { label: "Start estimating", href: `/estimation/${roomCode()}` },
        startNote: "Free. Nothing to install.",
        stepsTitle: "How a round works",
        steps: [
          {
            title: "Name the story",
            text: "The facilitator types a ticket number or a title and starts the round.",
          },
          {
            title: "Pick a card",
            text: "Everyone chooses in private. The room shows who has voted, not what they chose.",
          },
          {
            title: "Reveal",
            text: "All the cards turn over together, with names. The highest and lowest votes are usually where the useful talk starts.",
          },
          {
            title: "Agree and move on",
            text: "Settle on a number and start the next story. The room keeps a list, and you can copy the summary at the end.",
          },
        ],
        sections: [
          {
            title: "Why the deck has a 4",
            paragraphs: [
              "The cards are 1, 2, 3, 4, 5, 8 and 13, plus a question mark and a coffee cup. A normal Fibonacci deck jumps from 3 to 5, and teams lose time arguing about that gap. The 4 closes it.",
              "Play the question mark when you don't understand the story yet. Play the coffee cup when it is too small to be worth estimating.",
            ],
          },
          {
            title: "Why votes stay hidden",
            paragraphs: [
              "If a senior engineer says \"that's a 3\" first, most of the room will say 3. Hidden votes let people commit to their own number before they hear anyone else's.",
            ],
          },
          {
            title: "Working with Jira",
            paragraphs: [
              "You can type any ticket number without connecting anything. If you save your team with a free account and connect Jira, you can send the agreed estimate to the ticket from the room.",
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
            a: "No. You can open a room, invite people and estimate without one. Sign in for free if you want to save the session.",
          },
          {
            q: "Can I change the cards?",
            a: "Not today. There is one deck for everyone.",
          },
          {
            q: "Does it work on a phone?",
            a: "Yes. Teammates can join and vote from a phone browser.",
          },
        ],
        other: {
          text: "Closing the sprint too? Run the retrospective the same way: one link, no signup.",
          label: "See the retro tool",
          href: "/retrospective-tool",
        },
      }}
    />
  );
}
