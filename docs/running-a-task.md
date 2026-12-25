# Running a task

How to take a change from request to merged pull request with Officina, today. Every command runs on
the deployed server through `scripts/officina`, from a clone of this repository, with `fly` logged
in. Commands act as the project owner unless you pass `--as <email>`. When the server holds several
projects, as ours does, every command about one also needs `--repo <owner/name>`, left out below.

## The board

Most of what follows can also be done on the board at the public URL; sign-in links, inviting someone new and linking tasks are commands only. Get a sign-in link (it works once, for
the number of minutes set by `SIGN_IN_TTL_MINUTES` in `apps/api/src/people.ts`):

```bash
scripts/officina login-link
```

The first time someone signs in, the board shows a short guide: how to make a request, three examples to start from, what the yellow block means and how to add Officina to Claude. **Guide** in the sidebar opens it again.

To bring someone in, give them a role and send them the link it prints (valid for the number of days set by `INVITE_TTL_DAYS` in the same file):

```bash
scripts/officina invite --email gio@example.com --name "Gio" --role contributor --domains product
```

To see who accepted and who is active, list the project's members: their role, when they first signed in, when their latest link was sent and whether it was used, is still pending or expired, when they last opened the board and whether they added Officina to Claude.

```bash
scripts/officina members --repo ViciApp/vici-app
```

On the board, owners and maintainers have the same list under **Members**, and an owner can make a fresh invite link there for someone who has not signed in yet. When someone signs in for the first time, the project's owners get a line in their **Inbox**.

## From Claude

Add Officina to Claude once and do everything below from a chat, in plain words.

1. In claude.ai open **Customize > Connectors**, choose **Add > Add custom connector**, name it Officina and paste `<public URL>/mcp`. Press **Continue** and **Add**, keeping the sign-in it detects (OAuth, registered automatically), then **Connect**. The desktop app picks it up from the same account. In Claude Code: `claude mcp add --transport http officina <public URL>/mcp`, then `/mcp` to sign in.
2. Claude opens the board's **Connect an app** page. Sign in if asked, check that the address the page says the app is at is the one you are adding Officina to (claude.ai here; the app picks its own name), and press **Allow**. The welcome guide waits until after this page.
3. Ask things like "what is waiting on me in Officina?", "open a request: the Sign up button should say Join", or "show task 12 and help me check it". Claude asks what it needs, then calls Officina as you, with your role. An approval you give in chat is only a proposal: it shows in yellow on the task's page and counts once you press Approve there, or Discard to drop it. A maintainer or owner can ask Claude to pause a task that must wait (for example for another task to merge) and to resume it later, instead of answering its question with "wait".

To stop it, press **Revoke** next to it under **Connected apps** on the board. Removing the connector in Claude alone does not end its access.

## The flow at a glance

| You run                            | Then what happens                                                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task create`                      | A maintainer's or owner's request goes straight to triage; anyone else's is interviewed first (`task answer`). `--interview` or `--skip-interview` decides it. |
| `task accept`                      | The spec agent starts within about 15 seconds.                                                                                                                 |
| (wait)                             | The spec agent writes a spec, proposes to split the task into sub-tasks, or stops with a question.                                                             |
| `task approve` (or `task changes`) | Approval sends it to build, or opens the sub-tasks of a split; changes send it back to the spec agent.                                                         |
| (wait)                             | The builder pushes `officina/task-<n>`, Officina opens the pull request, two reviewers check it in turn, the chooser writes a checklist.                       |
| `task approve` (or `task changes`) | Your verification of the result. Low-risk changes in a project that allows it skip this step (below).                                                          |
| Approve and merge on GitHub        | As with any pull request. The task closes itself.                                                                                                              |

At any point, `task show` says where the task is and what it waits for, and ends with the exact next
command.

Two moments wait on a person instead of an agent. When an agent finds that the task needs something
agents cannot do or decide (a domain, a secret, a new host, an account, access, publishing somewhere
new), the task is handed to whoever can provide it, with the list of what is needed: the owner or a
maintainer, or the holders of the `product` domain for a business or product decision. `task answer`
resumes it, once each part is answered when it needs both, or at once when an owner answers. When the plan says a person must build it (or the lane forbids agents), it waits in
`ready` until a maintainer, or a contributor with the `developer` domain, runs
`task claim --number <n>` (or claims it on the board, or from Claude with `claim_build`). They build it on `officina/task-<n>` by hand or with their own agents,
push, and hand it in from the board ("Hand in the build"), from Claude (`hand_in_build`) or with
`task hand-in --number <n> --title "<pull request title>"`, adding `--body "<pull request body>"`
written in the project's pull request template when its config names one; it then
goes to the same review as an agent's build. When a reviewer sends it back, the task returns to
`building` with the builder still holding it, and `task show` (or `show_task` from Claude) says so
in what the task waits for and prints what each reviewer found on that build, most recent first,
with the file and line of each finding as the reviewer wrote it; earlier builds' reviews follow in
one line each. Fix those, push again and hand it in again. A developer who will not build it after all gives it
back from the board ("Hand the build back"), from Claude (`hand_back_build`) or with
`task hand-back --number <n>`, and the task returns to `ready`; a maintainer or an owner can hand
back another person's build the same way.

## Step by step

1. **See what exists.**

   ```bash
   scripts/officina task list
   ```

2. **Open a request.** Describe the outcome in plain words; say what must not change.

   ```bash
   scripts/officina task create --title "Short imperative title" --request "What you want, why, and what must stay as it is."
   ```

   A request from someone who may triage (a maintainer or the owner, as the CLI acts without
   `--as`) skips the interview: they would send it on anyway, so no interviewer session runs. It
   goes straight to triage, unless its words guard it and the owner must answer first.
   Add `--interview` to have one anyway, or `--skip-interview` to skip it for anyone.

   In an interview, the interviewer reads the request and the code it is about, then asks up to `MAX_INTERVIEW_QUESTIONS` (`packages/engine/src/brief.ts`) questions, one at a
   time, in the task thread. Answer each with `task answer --number 1 --text "..."`. When the
   request is clear it writes a summary with "done when" checks, renames the task in your words,
   and sends it to triage. `task submit --number 1` sends it to triage as it is, unless it is paused or waits for somebody else's answer.

3. **Accept it**, so the spec agent picks it up.

   ```bash
   scripts/officina task accept --number 1
   ```

4. **Read the spec or answer the question.** Run `task show` until the stage is `spec_review`, or it says `BLOCKED`. When agents need a business or product decision, the question goes to whoever holds the `product` domain; an account, access, a secret or anything else only the owner may provide goes to the owners, and a task that needs both waits for each part from its own people. A question that is someone else's to answer, such as a product decision, an owner hands to that member from the task page (Hand it to) or with Claude's `hand_question`; it then waits in their Inbox.

   ```bash
   scripts/officina task show --number 1
   scripts/officina task answer --number 1 --text "Your answer"
   ```

5. **Decide on the spec.**

   ```bash
   scripts/officina task approve --number 1
   scripts/officina task changes --number 1 --note "What to change in the spec"
   ```

   When the agent proposes a split, approving it opens the sub-tasks, each with a plan of its own to
   approve, and nothing is built for this task itself. To keep it whole, press "Keep as one task" on
   the board or ask Claude.

6. **Wait for build and review.** `task show` lists every agent run with its cost and a link to its
   live session in the Claude Console. The pull request link appears once the builder has pushed.

7. **Verify the result** on the pull request, using the chooser's checklist, then decide. Record
   what you checked for each item on the task page (**Check**: ok, a problem, or partly checked,
   with one line on how), or ask Claude to record it with `check_item`. The checklist comment on
   the pull request follows: an item is ticked once its latest check is ok, and says who checked
   it and how. `task show` lists the same items with where each stands. "Looks good" does not tick
   anything; items left open show as not checked.

   ```bash
   scripts/officina task approve --number 1
   scripts/officina task changes --number 1 --note "What is wrong"
   ```

8. **Merge on GitHub.** Approve and merge the pull request as usual; the webhook closes the task.
   A pull request merged before the task reached this step (while it was still built, reviewed or
   verified) is not undone: the task stops there, says who merged it and when, and waits for a
   maintainer (or the owner, when the result's check asks for them) to close it as done on the board with a
   reason, which records that it skipped verification, or to cancel it.

To stop a task at any time: `scripts/officina task cancel --number 1 --reason "Why"`.

To run every agent step on a task on one model tier instead of the one the engine's rule picks,
a maintainer or an owner forces it: `scripts/officina task force-model --number 1 --tier opus`
(or `haiku`, `sonnet`); `--tier rule` gives the choice back to the rule. It holds from the next
agent step, and the rule still sets how hard each step thinks.

To build a large request in order, a maintainer or an owner links its parts:
`scripts/officina task link --number 4 --parent 2 --after 3` makes task 4 a sub-task of task 2
that waits for task 3, replacing its earlier links (with neither option, it removes them). Links
change only until a task is built. A task is built only once every task it waits for has merged,
and a sub-task also waits while a sibling being built or reviewed changes the same files;
`task show` says what it waits for. The parent is never built itself: it closes on its own once its
sub-tasks have merged.

## Reviews on GitHub and low-risk changes

- **Copilot and people on GitHub.** When Copilot leaves inline comments on the pull request, or a person
  requests changes there, the task goes back to the builder with those comments, and comes back
  through review. Officina resolves those threads once the fix is verified. A Copilot review with no
  comment on the code but a verdict (green, blue or yellow) goes back to the builder too, once: it checks
  each point, changes what is right or finishes without a push, and answers on the pull request.
- **Asking Copilot for the review.** A pull request Officina opens is opened by the GitHub App,
  which has no Copilot seat, so a branch rule asking for Copilot's review does not start it. A
  project that sets `pull_request.copilot_review: true` in `.github/officina.yml` has Officina ask
  Copilot itself, as the person who requested the task, on the scheduler's next pass after the
  pull request is open (tasks already in flight get it too once the setting is on). That
  person needs GitHub connected in Officina and a Copilot seat (or the organization's permission to
  use Copilot review without one). When the request fails the task goes on and its timeline says
  why; ask for the review on GitHub by hand.
- **Other review bots.** A bot that comments on the code (CodeRabbit's inline comments, for example)
  sends the task back like Copilot. A bot that only writes a summary, as a review or as a comment on
  the pull request, counts once the project lists it in `pull_request.review_bots`. A comment
  reaches the builder a few minutes after the bot last edited it, so a "working on it" placeholder
  is never what the builder reads.
- **Failing checks.** A check suite or a commit status that fails on the pull request's head sends
  the task back to the builder with what failed, at any point from review to merge.
- **Commits from outside Officina.** When a bot, a person or GitHub's "Update branch" pushes to the
  task branch after the builder, Officina takes the new head in within a scheduler pass: the lane
  and guardrails are checked again and the task goes back to review, then to your verification.
  An "Update branch" that leaves every file of the change as it was keeps your verification: only
  the checks run again, and the pull request is approved and merged as the new head.
- **Low-risk changes.** In a green lane with `auto_verify: true`, a result that the chooser only asks
  to glance at skips the verification step, unless merging deploys to production
  (`release.on_merge: production`, the default). The spec is always approved by a person.
- **Who merges.** By default a person: Officina approves the pull request as the verifier when they
  have GitHub connected, then shows it as waiting for a person to merge. A project that sets
  `pull_request.auto_merge: true` lets the chooser decide, result by result, that GitHub may merge
  it once its checks pass; the task's plan says which it chose.

## When something goes wrong

- **An agent run failed or ran out of budget:** the task shows `BLOCKED` with the reason. Answer it
  to let the step run again, or cancel the task.
- **The task's agent runs cost $20 since it was last held for its spend:** the task shows `BLOCKED`
  with what they cost. Look at its runs first: agents that keep doing the same work need a person,
  not more budget. Answer it to let them spend $20 more, or cancel the task.
- **`the task changed meanwhile`:** someone or something acted first. Run `task show` and retry.
- **A red-lane task stops after the spec:** that is by design. Agents never build in the red lane; a
  person implements the approved spec.
