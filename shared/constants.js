const N_ = s => s;

export const URGENCY_OPTIONS = [
    {
        id: 'normal',
        title: N_('Normal'),
        subtitle: N_('Shows a brief toast banner and keeps the request stacked in the notification list'),
    },
    {
        id: 'high',
        title: N_('High'),
        subtitle: N_('Shows a high-priority banner above normal notifications and stacks in the list'),
    },
    {
        id: 'critical',
        title: N_('Critical'),
        subtitle: N_('Keeps the notification banner pinned on screen until you click or dismiss it'),
    },
];
