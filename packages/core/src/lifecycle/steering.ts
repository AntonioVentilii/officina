import { fail, memberCan, ok, type Handler } from './decision';

export const pause: Handler<'pause'> = (task, _command, actor, context) => {
  if (!memberCan(actor, context, 'steer')) return fail('not_allowed');
  if (task.paused) return fail('already_paused');
  return ok({ ...task, paused: true }, [{ type: 'paused' }]);
};

export const resume: Handler<'resume'> = (task, _command, actor, context) => {
  if (!memberCan(actor, context, 'steer')) return fail('not_allowed');
  if (!task.paused) return fail('not_paused');
  return ok({ ...task, paused: false }, [{ type: 'resumed' }]);
};

export const forceModel: Handler<'force_model'> = (task, command, actor, context) => {
  if (!memberCan(actor, context, 'steer')) return fail('not_allowed');
  // Asked twice, it changes nothing and records nothing the second time.
  if (command.tier === task.forcedModel) return ok(task, []);
  return ok({ ...task, forcedModel: command.tier }, [
    { type: 'model_forced', from: task.forcedModel, to: command.tier }
  ]);
};
