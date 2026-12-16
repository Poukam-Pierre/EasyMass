import moonIcon from '@iconify-icons/ph/moon-light';
import sunIcon from '@iconify-icons/ph/sun-light';
import { Icon } from "@iconify/react";
import { Box, Button, Chip, IconButton, Table, TableBody, TableCell, TableHead, TableRow, Tooltip, Typography } from "@mui/material";
import { extractApiErrorKey } from "@easy-messe/libs/utils";
import { theme } from "@easy-messe/libs/theme";
import { ReactNode, useEffect, useState } from "react";
import { useIntl } from "react-intl";
import { toast } from "react-toastify";
import AdministratorFormDialog from "../../components/Administrators/AdministratorFormDialog";
import { withAdminLayout } from "../../components/withAdminLayout";
import { useAuth } from "../../contexts/AuthContext";
import api, { apiErrorMessage } from "../../lib/api";

interface AdministratorRow {
    adminId: string;
    name: string;
    phone: string;
    role: 'ADMIN' | 'ENGINEER';
    sleepingAt: string | null;
    createdAt: string;
}

const SLEEP_ERROR_KEYS = new Set(['cannotSleepSelf', 'lastAwakeAdmin']);

export default function Administrators() {
    const { formatMessage, formatDate } = useIntl()
    const { admin: currentAdmin } = useAuth()
    const [administrators, setAdministrators] = useState<AdministratorRow[]>([])
    const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false)
    const [isLoading, setIsLoading] = useState<boolean>(true)
    const [sleepingId, setSleepingId] = useState<string | null>(null)

    const loadAdministrators = () => {
        api.get('/administrators')
            .then(({ data }) => setAdministrators(data))
            .catch((error) => toast.error(apiErrorMessage(error, formatMessage({ id: 'loadErrorGeneric' }))))
            .finally(() => setIsLoading(false));
    }

    useEffect(loadAdministrators, []) // eslint-disable-line react-hooks/exhaustive-deps

    // Administrators are never deleted (parishes keep pointing at the admin
    // who created them): they are put to sleep, which stops them logging in.
    const handleToggleSleep = async (administrator: AdministratorRow) => {
        const sleeping = !administrator.sleepingAt
        if (sleeping && administrator.adminId === currentAdmin?.adminId) {
            toast.error(formatMessage({ id: 'cannotSleepSelf' }));
            return;
        }
        const confirmId = sleeping ? 'adminSleepConfirm' : 'adminWakeConfirm'
        if (!window.confirm(formatMessage({ id: confirmId }, { name: administrator.name }))) return;
        setSleepingId(administrator.adminId)
        try {
            await api.patch(`/administrators/${administrator.adminId}/sleep`, { sleeping });
            toast.success(formatMessage({ id: sleeping ? 'putToSleepDone' : 'wokenUpDone' }));
            loadAdministrators();
        } catch (error) {
            const key = extractApiErrorKey(error, SLEEP_ERROR_KEYS);
            toast.error(key
                ? formatMessage({ id: key })
                : apiErrorMessage(error, formatMessage({ id: 'genericErrorMsg' })));
        } finally {
            setSleepingId(null)
        }
    }

    if (isLoading) {
        return <Typography sx={{ color: 'var(--body)' }}>{formatMessage({ id: 'loading' })}</Typography>;
    }

    return (
        <Box sx={{ display: 'grid', rowGap: '20px' }}>
            <AdministratorFormDialog isOpen={isCreateOpen} handleClose={() => setIsCreateOpen(false)} onCreated={loadAdministrators} />
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Typography variant="h2" color="primary" sx={{ paddingBottom: 0 }}>
                    {formatMessage({ id: 'administrators' })}
                </Typography>
                <Button variant="contained" onClick={() => setIsCreateOpen(true)}>
                    + {formatMessage({ id: 'createAdministrator' })}
                </Button>
            </Box>
            <Table>
                <TableHead>
                    <TableRow>
                        {['name', 'parishPhoneNumber', 'role', 'registrationDate', 'action'].map((key) => (
                            <TableCell key={key} sx={{ bgcolor: theme.palette.secondary.main, fontWeight: 600 }}>
                                {formatMessage({ id: key }).toUpperCase()}
                            </TableCell>
                        ))}
                    </TableRow>
                </TableHead>
                <TableBody>
                    {administrators.map((administrator) => (
                        <TableRow key={administrator.adminId}>
                            <TableCell sx={{ fontWeight: 600 }}>
                                {administrator.name}
                                {administrator.adminId === currentAdmin?.adminId && (
                                    <Chip size="small" label={formatMessage({ id: 'you' })} sx={{ marginLeft: 1 }} />
                                )}
                                {administrator.sleepingAt && (
                                    <Chip size="small" label={formatMessage({ id: 'sleepingLabel' })} sx={{ marginLeft: 1 }} />
                                )}
                            </TableCell>
                            <TableCell>{administrator.phone}</TableCell>
                            <TableCell>{administrator.role}</TableCell>
                            <TableCell>{formatDate(administrator.createdAt)}</TableCell>
                            <TableCell align="right">
                                {administrator.adminId !== currentAdmin?.adminId && (
                                    <Tooltip title={formatMessage({ id: administrator.sleepingAt ? 'wakeUp' : 'putToSleep' })}>
                                        <IconButton size="small" onClick={() => handleToggleSleep(administrator)} disabled={sleepingId === administrator.adminId}>
                                            <Icon icon={administrator.sleepingAt ? sunIcon : moonIcon} fontSize={18} color={administrator.sleepingAt ? 'var(--warning)' : 'var(--primary)'} />
                                        </IconButton>
                                    </Tooltip>
                                )}
                            </TableCell>
                        </TableRow>
                    ))}
                    {administrators.length === 0 && (
                        <TableRow><TableCell colSpan={5} sx={{ color: 'var(--body)' }}>{formatMessage({ id: 'noDataYet' })}</TableCell></TableRow>
                    )}
                </TableBody>
            </Table>
        </Box>
    );
}

Administrators.getLayout = function getLayout(page: ReactNode) {
    return withAdminLayout(page);
};
