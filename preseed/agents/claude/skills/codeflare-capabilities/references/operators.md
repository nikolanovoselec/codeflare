# Operators

I turn a recurring job into an operator with a defined input, permitted actions and a result you can check. You decide what it may read, what it may change and when it runs.

## A release brief without a repository checkout

Imagine you maintain a service that depends on a fast-moving library. You want the latest stable release explained in a few lines, with an exact quote you can check. You don't want a bot opening issues or posting comments.

I build that as a **Dispatcher**. A private Worker reads the configured repository through Codeflare, asks for a summary and checks the quote against the original release notes. The report includes the tag and source. If there are no notes, it says so. If access was denied or the quote is missing, it doesn't invent an answer.

The job runs without starting a workspace container. Codeflare checks your identity and permissions, mediates network and model requests and keeps credentials out of the operator. A job that needs a shell, a local checkout or a native build belongs to a different operator type, **Conductor**.

## From a local example to recurring work

I start with the smallest permissions and test the behavior locally or in approved CI. Connecting it requires a verified release, a manager who can install and enable it, and an invoker with access to the source and configured inference. Managing an operator doesn't automatically let you run it.

I check a manual run and its collected result before setting up a requested schedule. You choose the interval, such as every hour. Automatic runs need separate activation and valid delegated access. An interval is not a guaranteed clock time. If a run stalls, I start with its ID and the retained evidence rather than running it again.

## Try it

> Build a read-only Codeflare operator that summarizes the latest stable release of my library every 24 hours. Include a short quote and source link. Keep it local for now.

For your own job, tell me the source, the decision or report you want, and anything that must stay untouched. Asking for an example does not publish, install or run one.
