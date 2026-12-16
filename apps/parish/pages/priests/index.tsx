import moonIcon from '@iconify-icons/ph/moon-light';
import sunIcon from '@iconify-icons/ph/sun-light';
import editIcon from '@iconify-icons/fluent/edit-28-regular';
import { Icon } from "@iconify/react";
import {
    Box, Button, Chip, IconButton, Table, TableBody, TableCell,
    TableHead, TableRow, Tooltip, Typography
} from "@mui/material";
import { theme } from "@easy-messe/libs/theme";
import { ReactNode, useEffect, useState } from "react";
import { useIntl } from "react-intl";
import { toast } from "react-toastify";
import PriestFormDialog from "../../components/Priests/PriestFormDialog";
import { withParishLayout } from "../../components/withParishLayout";
import api, { apiErrorMessage } from "../../lib/api";

export interface PriestRow {
    priestId: string;
    firstName: string;
    secondName: string;
    birthDate: string;
    phoneNumber: string;
    authNumber: string;
    available: boolean;
    sleepingAt: string | null;
}

export default function Priests() {
    const { formatMessage } = useIntl()
    const [priests, setPriests] = useState<PriestRow[]>([])
    const [editing, setEditing] = useState<PriestRow | null>(null)
    const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false)
    const [isLoading, setIsLoading] = useState<boolean>(true)
    const [sleepingId, setSleepingId] = useState<string | null>(null)

    const loadPriests = () => {
        api.get('/priest')
            .then(({ data }) => setPriests(data))
            .catch((error) => toast.error(apiErrorMessage(error, formatMessage({ id: 'loadErrorGeneric' }))))
            .finally(() => setIsLoading(false));
    }

    useEffect(loadPriests, []) // eslint-disable-line react-hooks/exhaustive-deps

    // Priests are never deleted (masses keep pointing at them): they are
    // put to sleep instead, which also takes them off the available roster.
    const handleToggleSleep = async (priest: PriestRow) => {
        const sleeping = !priest.sleepingAt
        const name = `${priest.firstName} ${priest.secondName}`
        setSleepingId(priest.priestId)
        try {
            let message = formatMessage({ id: 'priestWakeConfirm' }, { name })
            if (sleeping) {
                const { data: check } = await api.get<{ upcomingMasses: number }>(`/priest/${priest.priestId}/sleep-check`);
                message = [
                    formatMessage({ id: 'priestSleepConfirm' }, { name }),
                    check.upcomingMasses > 0 && formatMessage({ id: 'priestSleepMassesWarning' }, { count: check.upcomingMasses }),
                ].filter(Boolean).join('\n\n')
            }
            if (!window.confirm(message)) return;
            await api.patch(`/priest/${priest.priestId}/sleep`, { sleeping });
            toast.success(formatMessage({ id: sleeping ? 'putToSleepDone' : 'wokenUpDone' }));
            loadPriests();
        } catch (error) {
            toast.error(apiErrorMessage(error, formatMessage({ id: 'genericErrorMsg' })));
        } finally {
            setSleepingId(null)
        }
    }

    return (
        <Box sx={{ display: 'grid', rowGap: '20px' }}>
            <PriestFormDialog
                isOpen={!!editing || isCreateOpen}
                handleClose={() => { setEditing(null); setIsCreateOpen(false); }}
                priest={editing}
                onSaved={loadPriests}
            />
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Typography variant="h2" color="primary" sx={{ paddingBottom: 0 }}>
                    {formatMessage({ id: 'priests' })}
                </Typography>
                <Button variant="contained" onClick={() => setIsCreateOpen(true)}>
                    + {formatMessage({ id: 'createPriest' })}
                </Button>
            </Box>
            {isLoading ? (
                <Typography variant="body2">{formatMessage({ id: 'loading' })}</Typography>
            ) : (
            <Table>
                <TableHead>
                    <TableRow>
                        {['name', 'parishPhoneNumber', 'authNumber', 'status', 'action'].map((key) => (
                            <TableCell key={key} sx={{ bgcolor: theme.palette.secondary.main, fontWeight: 600 }}>
                                {formatMessage({ id: key }).toUpperCase()}
                            </TableCell>
                        ))}
                    </TableRow>
                </TableHead>
                <TableBody>
                    {priests.map((priest) => (
                        <TableRow key={priest.priestId}>
                            <TableCell sx={{ fontWeight: 600 }}>{priest.firstName} {priest.secondName}</TableCell>
                            <TableCell>{priest.phoneNumber}</TableCell>
                            <TableCell>{priest.authNumber}</TableCell>
                            <TableCell>
                                {priest.sleepingAt ? (
                                    <Chip size="small" label={formatMessage({ id: 'sleepingLabel' })} variant="outlined" />
                                ) : (
                                <Tooltip title={formatMessage({ id: priest.available ? 'priestAvailable' : 'priestUnavailable' })}>
                                    <Chip
                                        size="small"
                                        label={formatMessage({ id: priest.available ? 'priestAvailable' : 'priestUnavailable' })}
                                        color={priest.available ? 'success' : 'default'}
                                    />
                                </Tooltip>
                                )}
                            </TableCell>
                            <TableCell align="right">
                                <IconButton size="small" onClick={() => setEditing(priest)}>
                                    <Icon icon={editIcon} fontSize={18} />
                                </IconButton>
                                <Tooltip title={formatMessage({ id: priest.sleepingAt ? 'wakeUp' : 'putToSleep' })}>
                                    <IconButton size="small" onClick={() => handleToggleSleep(priest)} disabled={sleepingId === priest.priestId}>
                                        <Icon icon={priest.sleepingAt ? sunIcon : moonIcon} fontSize={18} color={priest.sleepingAt ? 'var(--warning)' : 'var(--primary)'} />
                                    </IconButton>
                                </Tooltip>
                            </TableCell>
                        </TableRow>
                    ))}
                    {priests.length === 0 && (
                        <TableRow><TableCell colSpan={5} sx={{ color: 'var(--body)' }}>{formatMessage({ id: 'noDataYet' })}</TableCell></TableRow>
                    )}
                </TableBody>
            </Table>
            )}
        </Box>
    );
}

Priests.getLayout = function getLayout(page: ReactNode) {
    return withParishLayout(page);
};
