import { useState, useEffect, useRef, memo } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import {
  Clock,
  Brain,
  Cog,
  CheckCircle2,
  AlertCircle,
  Circle,
  Pencil,
  Trash2,
  Archive,
  RotateCw,
  MessageSquare,
} from 'lucide-react';
import type { Task, AgentStatus } from '@/types';
import { getAgentDisplay } from '@/lib/agent-config';
import { getPriorityDisplay } from '@/lib/priority-config';
import { cn, formatDuration } from '@/lib/utils';
import { openTaskInChat } from '@/lib/neon-chat';
import { useGoalLinks } from '@/lib/neon-goals';


const agentStatusConfig: Record<
  AgentStatus,
  { icon: React.ElementType; label: string; className: string }
> = {
  idle: { icon: Circle, label: 'Idle', className: 'text-muted-foreground' },
  planning: { icon: Brain, label: 'Planning', className: 'text-purple-400' },
  executing: { icon: Cog, label: 'Executing', className: 'text-blue-400' },
  complete: { icon: CheckCircle2, label: 'Complete', className: 'text-emerald-400' },
  failed: { icon: AlertCircle, label: 'Failed', className: 'text-red-400' },
};

function formatElapsed(startedAt?: number): string {
  if (!startedAt) return '';
  return formatDuration(Date.now() - startedAt);
}

function formatCompletedDuration(startedAt?: number, completedAt?: number): string {
  if (!startedAt || !completedAt) return '';
  return formatDuration(completedAt - startedAt);
}

interface TaskCardProps {
  task: Task;
  onClick: () => void;
  isDragOverlay?: boolean;
  onEdit?: (task: Task) => void;
  onDelete?: (task: Task) => void;
  onArchive?: (task: Task) => void;
  onUnarchive?: (task: Task) => void;
  onRetry?: (task: Task) => void;
}

function TaskCardComponent({ task, onClick, isDragOverlay = false, onEdit, onDelete, onArchive, onUnarchive, onRetry }: TaskCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } =
    useDraggable({
      id: task.id,
      disabled: task.archived || isDragOverlay // The overlay is presentational; don't register a second draggable.
    });
  const agentDisplay = task.agentType ? getAgentDisplay(task.agentType) : undefined;
  const linkedGoals = useGoalLinks().filter((link) => link.projectId === task.projectId && link.cardId === task.id);

  // Suppress click that fires immediately after a drag ends
  const wasDragging = useRef(false);
  useEffect(() => {
    if (isDragging) {
      wasDragging.current = true;
    } else if (wasDragging.current) {
      // Clear on next frame so the click event from drag-end is suppressed
      const id = requestAnimationFrame(() => { wasDragging.current = false; });
      return () => cancelAnimationFrame(id);
    }
  }, [isDragging]);

  const style = isDragging && transform
    ? { transform: CSS.Translate.toString(transform) }
    : undefined;

  const agentStatus = agentStatusConfig[task.agentStatus];
  const StatusIcon = agentStatus.icon;
  const isActive = task.agentStatus === 'executing' || task.agentStatus === 'planning';
  const priorityDisplay = getPriorityDisplay(task.priority);

  const [elapsed, setElapsed] = useState('');
  useEffect(() => {
    if (!isActive || !task.startedAt) {
      setElapsed('');
      return;
    }
    const tick = () => setElapsed(formatElapsed(task.startedAt!));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [isActive, task.startedAt]);

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className={cn(
        // A touch drag must take ownership of the pointer after the
        // TouchSensor's press-and-hold activation. `touch-manipulation`
        // lets the browser cancel the sensor for a rail/column pan.
        'group relative cursor-grab touch-none active:cursor-grabbing rounded-lg border border-border bg-card p-3 shadow-sm transition-all max-lg:select-none',
        'hover:border-primary/30 hover:shadow-md',
        priorityDisplay?.borderClass,
        isDragging && 'z-50 rotate-2 scale-105 shadow-xl opacity-90',
        isActive && 'border-primary/20',
        task.archived && 'opacity-60 bg-muted'
      )}
      onClick={() => { if (!wasDragging.current) onClick(); }}
    >

      {/* Action buttons — top right, visible on hover */}
      {(onEdit || onDelete || onArchive || onUnarchive || onRetry) && (
        <div
          className="relative mb-1 flex items-center justify-end gap-0.5 opacity-100 transition-opacity lg:absolute lg:right-2 lg:top-2 lg:mb-0 lg:opacity-0 lg:group-hover:opacity-100"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {!task.archived && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                openTaskInChat(task);
              }}
              className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-sky-400 lg:h-6 lg:w-6"
              aria-label="Open in chat"
              title="Open in chat"
            >
              <MessageSquare className="h-3 w-3" />
            </button>
          )}
          {onRetry && task.agentStatus === 'failed' && !task.archived && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onRetry(task);
              }}
              className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-amber-400 lg:h-6 lg:w-6"
              aria-label="Retry task"
            >
              <RotateCw className="h-3 w-3" />
            </button>
          )}
          {onEdit && !task.archived && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onEdit(task);
              }}
              className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground lg:h-6 lg:w-6"
              aria-label="Edit task"
            >
              <Pencil className="h-3 w-3" />
            </button>
          )}
          {onArchive && (task.columnId === 'done' || task.agentStatus === 'failed') && !task.archived && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onArchive(task);
              }}
              className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground lg:h-6 lg:w-6"
              aria-label="Archive task"
            >
              <Archive className="h-3 w-3" />
            </button>
          )}
          {onUnarchive && task.archived && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onUnarchive(task);
              }}
              className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground lg:h-6 lg:w-6"
              aria-label="Unarchive task"
            >
              <Archive className="h-3 w-3" />
            </button>
          )}
          {onDelete && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDelete(task);
              }}
              className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-red-400 lg:h-6 lg:w-6"
              aria-label="Delete task"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      <div>
        {/* Title with priority emoji */}
        <h3 className="line-clamp-2 pr-16 text-base font-medium leading-snug text-card-foreground">
          {priorityDisplay && <span className="mr-1">{priorityDisplay.emoji}</span>}{task.title}
        </h3>

        {/* Description preview */}
        <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-muted-foreground">
          {task.description}
        </p>

        {linkedGoals.length > 0 && (
          <div className="mt-2 flex min-w-0 items-center gap-1" title={linkedGoals.map((link) => `${link.goalTitle} · ${link.objectiveText}`).join('\n')}>
            <span className="max-w-full truncate rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] text-violet-700 dark:text-violet-300">
              Goal: {linkedGoals[0].goalTitle} · {linkedGoals[0].objectiveText}
            </span>
            {linkedGoals.length > 1 && <span className="shrink-0 text-[10px] text-muted-foreground">+{linkedGoals.length - 1}</span>}
          </div>
        )}

        {/* Footer */}
        <div className="mt-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {/* Model badge (only when this card overrides the agent's default model) */}
            {task.model && (
              <span className="inline-flex max-w-[9rem] items-center truncate rounded-full bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-400" title={`Model: ${task.model}`}>
                {task.model}
              </span>
            )}
            {/* Agent type badge */}
            {task.agentType && task.columnId !== 'backlog' && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {agentDisplay?.emoji} {agentDisplay?.label}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {/* Elapsed time (running) */}
            {isActive && elapsed && (
              <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                <Clock className="h-3 w-3" />
                {elapsed}
              </span>
            )}

            {/* Duration (completed/failed) */}
            {!isActive && (task.agentStatus === 'complete' || task.agentStatus === 'failed') && task.startedAt && task.completedAt && (
              <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                <Clock className="h-3 w-3" />
                {formatCompletedDuration(task.startedAt, task.completedAt)}
              </span>
            )}

            {/* Agent status */}
            <div className={cn('flex items-center gap-1', agentStatus.className)}>
              <StatusIcon
                className={cn(
                  'h-3.5 w-3.5',
                  task.agentStatus === 'executing' && 'animate-spin',
                  task.agentStatus === 'planning' && 'animate-pulse'
                )}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Active indicator bar */}
      {isActive && (
        <div
          className="absolute inset-x-0 bottom-0 h-0.5 rounded-b-lg bg-primary"
        />
      )}
    </div>
  );
}

export const TaskCard = memo(TaskCardComponent);
