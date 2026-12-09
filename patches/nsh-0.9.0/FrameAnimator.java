package com.longbridge.nsh;

import android.animation.ValueAnimator;
import android.view.Choreographer;
import android.view.animation.AnimationUtils;
import java.util.ArrayList;

/** Sample NSH's keyframes on the display clock, in the milliseconds specified by the app. */
final class FrameAnimator extends ValueAnimator implements Choreographer.FrameCallback {
    private boolean started;
    private boolean paused;
    private long startMs;
    private long pausedAtMs;

    public static FrameAnimator ofFloat(float... values) {
        FrameAnimator animator = new FrameAnimator();
        animator.setFloatValues(values);
        return animator;
    }

    @Override public void start() {
        if (started) cancel();
        started = true;
        paused = false;
        startMs = AnimationUtils.currentAnimationTimeMillis() + getStartDelay();
        if (getListeners() != null) {
            for (AnimatorListener listener : new ArrayList<>(getListeners())) listener.onAnimationStart(this);
        }
        if (started && getStartDelay() == 0) setCurrentFraction(0f);
        if (started && !paused) Choreographer.getInstance().postFrameCallback(this);
    }

    @Override public void pause() {
        if (!started || paused) return;
        paused = true;
        pausedAtMs = AnimationUtils.currentAnimationTimeMillis();
        Choreographer.getInstance().removeFrameCallback(this);
    }

    @Override public void resume() {
        if (!started || !paused) return;
        paused = false;
        startMs += AnimationUtils.currentAnimationTimeMillis() - pausedAtMs;
        Choreographer.getInstance().postFrameCallback(this);
    }

    @Override public boolean isPaused() { return paused; }

    @Override public void doFrame(long timeNanos) {
        if (!started || paused) return;
        long elapsed = timeNanos / 1_000_000L - startMs;
        if (elapsed >= 0) {
            int repeats = getRepeatCount();
            long duration = getDuration();
            boolean finished = duration == 0 || (repeats != INFINITE && elapsed >= duration * (1L + repeats));
            float fraction = finished ? 1f + Math.max(0, repeats) : (float) elapsed / duration;
            setCurrentFraction(fraction);
            if (finished && started) finish(false);
        }
        if (started && !paused) Choreographer.getInstance().postFrameCallback(this);
    }

    @Override public void setCurrentPlayTime(long ms) {
        long now = paused ? pausedAtMs : AnimationUtils.currentAnimationTimeMillis();
        startMs = now - ms;
        setCurrentFraction(getDuration() == 0 ? 1 : (float) ms / getDuration());
    }

    @Override public boolean isStarted() { return started; }
    @Override public boolean isRunning() { return started && !paused && AnimationUtils.currentAnimationTimeMillis() >= startMs; }
    @Override public void cancel() { if (started) finish(true); }

    private void finish(boolean cancelled) {
        started = false;
        paused = false;
        Choreographer.getInstance().removeFrameCallback(this);
        if (getListeners() == null) return;
        ArrayList<AnimatorListener> listeners = new ArrayList<>(getListeners());
        if (cancelled) for (AnimatorListener listener : listeners) listener.onAnimationCancel(this);
        for (AnimatorListener listener : listeners) listener.onAnimationEnd(this);
    }
}
