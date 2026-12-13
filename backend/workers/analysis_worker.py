"""Small PostgreSQL-backed worker for durable session analysis jobs."""

import asyncio
import logging
import math
import os
import signal
from contextlib import contextmanager

from config import settings
from database import async_session_maker, engine
from seed_reference_data import missing_skill_ids
from services.analysis_jobs import claim_next_job, process_job, recover_stale_jobs
from services.analysis_observability import transaction_events
from services.goal_evaluation import (
    claim_next_goal_run,
    process_goal_run,
    recover_stale_goal_runs,
)

logger = logging.getLogger(__name__)

SHUTDOWN_GRACE_SECONDS = 2.0
CANCELLATION_TIMEOUT_SECONDS = 1.0
DISPOSE_TIMEOUT_SECONDS = 1.0


class WorkerShutdownTimeout(RuntimeError):
    """Owned asynchronous work did not finish within the shutdown budget."""


class _StopBeforeCommit(Exception):
    """Roll back a recovery/claim transaction when shutdown wins the race."""


async def _cancel_and_wait(task: asyncio.Task, timeout: float) -> None:
    requested = task.cancel()
    done, _ = await asyncio.wait({task}, timeout=timeout)
    if not done:
        raise WorkerShutdownTimeout("analysis worker cancellation timed out")
    if task.cancelled() and requested:
        return
    # Only our own requested cancellation is an expected shutdown result.
    task.result()


async def run_forever(
    stop_event: asyncio.Event | None = None,
    *,
    session_factory=None,
    poll_seconds: float | None = None,
    shutdown_grace_seconds: float = SHUTDOWN_GRACE_SECONDS,
    cancellation_timeout_seconds: float = CANCELLATION_TIMEOUT_SECONDS,
) -> None:
    """Stop claims immediately; drain one active job, then cancel its transaction.

    The caller owns signal handlers and the engine. Injected session factories
    keep tests and embedded callers from disposing a shared application engine.
    """
    stopping = stop_event if stop_event is not None else asyncio.Event()
    factory = session_factory if session_factory is not None else async_session_maker
    poll = (
        settings.ANALYSIS_WORKER_POLL_SECONDS if poll_seconds is None else poll_seconds
    )
    for duration in (poll, shutdown_grace_seconds, cancellation_timeout_seconds):
        if not math.isfinite(duration) or duration <= 0:
            raise ValueError("worker polling and shutdown budgets must be positive")
    if stopping.is_set():
        return

    processing = False

    last_missing = frozenset()

    def check_stop():
        if stopping.is_set():
            raise _StopBeforeCommit

    async def poll_one(kind, recover, claim, process):
        nonlocal processing, last_missing
        with transaction_events():
            async with factory() as db, db.begin():
                check_stop()
                if kind == "analysis":
                    missing = await missing_skill_ids(db)
                    check_stop()
                    if missing != last_missing:
                        if missing:
                            logger.error(
                                "Analysis paused: missing built-in skills [%s]; "
                                "check seed_reference_data",
                                ", ".join(sorted(missing)),
                            )
                        else:
                            logger.info("Built-in skills complete; resuming analysis")
                        last_missing = missing
                    if missing:
                        return False
                recovered = await recover(db)
                check_stop()
                job_id = await claim(db)
                check_stop()

        # A signal crossing an acknowledged commit leaves just this one
        # running item for stale recovery. Never pre-claim the other queue.
        check_stop()
        if recovered:
            logger.warning("Recovered %d stale %s job(s)", recovered, kind)
        if job_id is None:
            return False
        processing = True
        try:
            await process(job_id, factory)
        finally:
            processing = False
        return True

    async def poll_jobs():
        queues = (
            ("analysis", recover_stale_jobs, claim_next_job, process_job),
            ("goal", recover_stale_goal_runs, claim_next_goal_run, process_goal_run),
        )
        while not stopping.is_set():
            progressed = False
            failures = 0
            for queue in queues:
                if stopping.is_set():
                    return
                try:
                    if await poll_one(*queue):
                        progressed = True
                except _StopBeforeCommit:
                    return
                except Exception as exc:
                    # Processors normally persist their own failure. Never
                    # invent a retry if that transaction itself failed.
                    logger.error(
                        "Worker %s poll failed (%s)", queue[0], type(exc).__name__
                    )
                    failures += 1
                    if failures == len(queues):
                        raise
            if not progressed:
                try:
                    await asyncio.wait_for(stopping.wait(), timeout=poll)
                except TimeoutError:
                    pass

    worker = asyncio.create_task(poll_jobs(), name="analysis-worker-loop")
    stop_waiter = asyncio.create_task(stopping.wait(), name="analysis-worker-stop")
    cancellation_requested = False
    try:
        done, _ = await asyncio.wait(
            {worker, stop_waiter}, return_when=asyncio.FIRST_COMPLETED
        )
        if worker in done:
            await worker
            return
        if processing:
            done, _ = await asyncio.wait({worker}, timeout=shutdown_grace_seconds)
            if worker in done:
                await worker
                return
        cancellation_requested = True
        await _cancel_and_wait(worker, cancellation_timeout_seconds)
    finally:
        # This waiter is ours, so consuming its requested cancellation is safe.
        owner = asyncio.current_task()
        cancellations = owner.cancelling()
        stop_waiter.cancel()
        try:
            await stop_waiter
        except asyncio.CancelledError:
            if owner.cancelling() > cancellations:
                raise
        finally:
            if not worker.done() and not cancellation_requested:
                await _cancel_and_wait(worker, cancellation_timeout_seconds)


@contextmanager
def _stop_signals(stopping: asyncio.Event):
    """Install handlers only for this CLI invocation, restoring every handler."""
    loop = asyncio.get_running_loop()
    installed = []

    def request_stop():
        if not stopping.is_set():
            logger.info("Analysis worker shutdown requested")
            stopping.set()

    def fallback_handler(_signum, _frame):
        loop.call_soon_threadsafe(request_stop)

    try:
        for signum in (signal.SIGTERM, signal.SIGINT):
            previous = signal.getsignal(signum)
            try:
                loop.add_signal_handler(signum, request_stop)
                use_loop = True
            except (NotImplementedError, RuntimeError):
                # Supported only where signal.signal is allowed (main thread).
                # Failure propagates rather than silently running without stop.
                signal.signal(signum, fallback_handler)
                use_loop = False
            installed.append((signum, previous, use_loop))
        yield
    finally:
        for signum, previous, use_loop in reversed(installed):
            if use_loop:
                loop.remove_signal_handler(signum)
            signal.signal(signum, previous)


async def _dispose_engine() -> None:
    close = asyncio.create_task(engine.dispose(), name="analysis-worker-dispose")
    cancellation_requested = False
    try:
        done, _ = await asyncio.wait({close}, timeout=DISPOSE_TIMEOUT_SECONDS * 0.75)
        if not done:
            cancellation_requested = True
            await _cancel_and_wait(close, DISPOSE_TIMEOUT_SECONDS * 0.25)
            raise WorkerShutdownTimeout("analysis worker engine disposal timed out")
        close.result()
    finally:
        if not close.done() and not cancellation_requested:
            await _cancel_and_wait(close, DISPOSE_TIMEOUT_SECONDS * 0.25)


async def _run_cli() -> None:
    stopping = asyncio.Event()
    with _stop_signals(stopping):
        try:
            await run_forever(stopping)
        except WorkerShutdownTimeout:
            # asyncio.run otherwise waits without a bound for cancellation-
            # resistant tasks during loop.close. Only this owned CLI may force
            # a nonzero exit; a successful graceful exit never uses this path.
            logger.error("Analysis worker could not cancel owned work safely")
            os._exit(1)
        finally:
            try:
                await _dispose_engine()
            except WorkerShutdownTimeout:
                logger.error("Analysis worker could not release its engine safely")
                os._exit(1)


def main() -> None:
    logging.basicConfig(level=logging.INFO)
    try:
        asyncio.run(_run_cli())
    except (Exception, asyncio.CancelledError, KeyboardInterrupt) as exc:
        # Driver/provider exceptions can contain credentials. Preserve failure
        # as nonzero without emitting their message or traceback.
        logger.error("Analysis worker exited with %s", type(exc).__name__)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
