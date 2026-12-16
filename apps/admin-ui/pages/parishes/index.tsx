import searchIcon from '@iconify-icons/fluent/search-24-regular';
import mailIcon from '@iconify-icons/ph/envelope-simple-light';
import keyIcon from '@iconify-icons/ph/key-light';
import moonIcon from '@iconify-icons/ph/moon-light';
import sunIcon from '@iconify-icons/ph/sun-light';
import { Icon } from "@iconify/react";
import { extractApiErrorKey } from "@easy-messe/libs/utils";
import {
    Box, Button, Chip, IconButton, InputBase, Switch, Table, TableBody,
    TableCell, TableHead, TableRow, Tooltip, Typography
} from "@mui/material";
import { theme } from "@easy-messe/libs/theme";
import { useRouter } from "next/router";
import { ReactNode, useEffect, useState } from "react";
import { useIntl } from "react-intl";
import { toast } from "react-toastify";
import ParishFormDialog from "../../components/Parishes/ParishFormDialog";
import { withAdminLayout } from "../../components/withAdminLayout";
import api, { apiErrorMessage } from "../../lib/api";

interface ParishRow {
    parishId: string;
    name: string;
    phone: string;
    managerName: string;
    createdAt: string;
    isBlocked: boolean;
    payoutBlocked: boolean;
    city: { city_name: string } | null;
    user: { email: string; emailVerifiedAt: string | null };
}

const RESEND_SETUP_ERROR_KEYS = new Set(['accountAlreadyActive']);
const PASSWORD_RESET_ERROR_KEYS = new Set(['accountPendingSetup']);

/** Sleep mode = hidden from believers AND unable to withdraw. */
const isAsleep = (parish: ParishRow) => parish.isBlocked && parish.payoutBlocked;

export default function Parishes() {
    const { formatMessage, formatDate, formatNumber } = useIntl()
    const { push } = useRouter()
    const [parishes, setParishes] = useState<ParishRow[]>([])
    const [search, setSearch] = useState<string>('')
    const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false)
    const [isLoading, setIsLoading] = useState<boolean>(true)
    const [pendingBlockId, setPendingBlockId] = useState<string | null>(null)
    const [pendingPayoutId, setPendingPayoutId] = useState<string | null>(null)
    const [pendingSleepId, setPendingSleepId] = useState<string | null>(null)
    const [pendingResendId, setPendingResendId] = useState<string | null>(null)
    const [pendingResetId, setPendingResetId] = useState<string | null>(null)

    const loadParishes = () => {
        setIsLoading(true)
        api.get('/parishes', { params: search ? { name: search } : {} })
            .then(({ data }) => setParishes(data))
            .catch((error) => toast.error(apiErrorMessage(error, formatMessage({ id: 'loadErrorGeneric' }))))
            .finally(() => setIsLoading(false))
    }

    useEffect(loadParishes, [search]) // eslint-disable-line react-hooks/exhaustive-deps

    const handleToggleBlock = async (parish: ParishRow) => {
        setPendingBlockId(parish.parishId)
        try {
            await api.patch(`/parishes/${parish.parishId}/block`, { isBlocked: !parish.isBlocked });
            toast.success(formatMessage({ id: parish.isBlocked ? 'parishUnblocked' : 'parishBlocked' }));
            loadParishes();
        } catch (error) {
            toast.error(apiErrorMessage(error, formatMessage({ id: 'genericErrorMsg' })));
        } finally {
            setPendingBlockId(null)
        }
    }

    const handleTogglePayoutBlock = async (parish: ParishRow) => {
        setPendingPayoutId(parish.parishId)
        try {
            await api.patch(`/parishes/${parish.parishId}/payout-block`, { payoutBlocked: !parish.payoutBlocked });
            toast.success(formatMessage({ id: 'saved' }));
            loadParishes();
        } catch (error) {
            toast.error(apiErrorMessage(error, formatMessage({ id: 'genericErrorMsg' })));
        } finally {
            setPendingPayoutId(null)
        }
    }

    const handleResendSetup = async (parish: ParishRow, event: React.MouseEvent) => {
        event.stopPropagation();
        setPendingResendId(parish.parishId)
        try {
            await api.post(`/parishes/${parish.parishId}/resend-setup`);
            toast.success(formatMessage({ id: 'setupEmailResent' }));
        } catch (error) {
            const key = extractApiErrorKey(error, RESEND_SETUP_ERROR_KEYS);
            toast.error(key
                ? formatMessage({ id: key })
                : apiErrorMessage(error, formatMessage({ id: 'genericErrorMsg' })));
            loadParishes();
        } finally {
            setPendingResendId(null)
        }
    }

    // Emails the parish a reset link; the admin never sees or sets the
    // password. For a parish that forgot it and can't use "Forgot password?".
    const handleSendPasswordReset = async (parish: ParishRow, event: React.MouseEvent) => {
        event.stopPropagation();
        if (!window.confirm(formatMessage({ id: 'sendPasswordResetConfirm' }, { email: parish.user.email }))) return;
        setPendingResetId(parish.parishId)
        try {
            await api.post(`/parishes/${parish.parishId}/send-password-reset`);
            toast.success(formatMessage({ id: 'passwordResetEmailSent' }));
        } catch (error) {
            const key = extractApiErrorKey(error, PASSWORD_RESET_ERROR_KEYS);
            toast.error(key
                ? formatMessage({ id: key })
                : apiErrorMessage(error, formatMessage({ id: 'genericErrorMsg' })));
            loadParishes();
        } finally {
            setPendingResetId(null)
        }
    }

    // Parishes are never deleted (their masses, orders and money history
    // must stay): they are put to sleep, i.e. both switches turned off.
    const handleToggleSleep = async (parish: ParishRow, event: React.MouseEvent) => {
        event.stopPropagation();
        const sleeping = !isAsleep(parish)
        setPendingSleepId(parish.parishId)
        try {
            let message = formatMessage({ id: 'parishWakeConfirm' }, { name: parish.name })
            if (sleeping) {
                const { data: check } = await api.get<{ balance: number; paidUpcomingMasses: number }>(
                    `/parishes/${parish.parishId}/sleep-check`
                );
                message = [
                    formatMessage({ id: 'parishSleepConfirm' }, { name: parish.name }),
                    check.balance > 0 && formatMessage(
                        { id: 'parishSleepBalanceWarning' },
                        { balance: formatNumber(check.balance, { style: 'currency', currency: 'xaf' }) }
                    ),
                    check.paidUpcomingMasses > 0 && formatMessage(
                        { id: 'parishSleepPaidMassesWarning' },
                        { count: check.paidUpcomingMasses }
                    ),
                ].filter(Boolean).join('\n\n')
            }
            if (!window.confirm(message)) return;
            await api.patch(`/parishes/${parish.parishId}/sleep`, { sleeping });
            toast.success(formatMessage({ id: sleeping ? 'putToSleepDone' : 'wokenUpDone' }));
            loadParishes();
        } catch (error) {
            toast.error(apiErrorMessage(error, formatMessage({ id: 'genericErrorMsg' })));
        } finally {
            setPendingSleepId(null)
        }
    }

    return (
        <Box sx={{ display: 'grid', rowGap: '20px' }}>
            <ParishFormDialog isOpen={isCreateOpen} handleClose={() => setIsCreateOpen(false)} onCreated={loadParishes} />
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Typography variant="h2" color="primary" sx={{ paddingBottom: 0 }}>
                    {formatMessage({ id: 'listOfParish' })}
                </Typography>
                <Button variant="contained" onClick={() => setIsCreateOpen(true)}>
                    + {formatMessage({ id: 'addParish' })}
                </Button>
            </Box>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'auto 1fr', alignItems: 'center', columnGap: 1, width: '320px' }}>
                <Icon icon={searchIcon} fontSize={20} />
                <InputBase
                    placeholder={formatMessage({ id: 'search' })}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                />
            </Box>
            <Table>
                <TableHead>
                    <TableRow>
                        {['name', 'parishCity', 'leadParishName', 'parishPhoneNumber', 'registrationDate', 'status', 'withdrawal', 'action'].map((key) => (
                            <TableCell key={key} sx={{ bgcolor: theme.palette.secondary.main, fontWeight: 600 }}>
                                {formatMessage({ id: key }).toUpperCase()}
                            </TableCell>
                        ))}
                    </TableRow>
                </TableHead>
                <TableBody>
                    {parishes.map((parish) => (
                        <TableRow
                            key={parish.parishId}
                            hover
                            sx={{ cursor: 'pointer' }}
                            onClick={() => push(`/parishes/${parish.parishId}`)}
                        >
                            <TableCell sx={{ fontWeight: 600 }}>
                                {parish.name}
                                {!parish.user.emailVerifiedAt && (
                                    <Chip label={formatMessage({ id: 'pendingSetup' })} size="small" color="warning" variant="outlined" sx={{ marginLeft: 1 }} />
                                )}
                                {isAsleep(parish) && (
                                    <Chip label={formatMessage({ id: 'sleepingLabel' })} size="small" sx={{ marginLeft: 1 }} />
                                )}
                            </TableCell>
                            <TableCell>{parish.city?.city_name ?? '-'}</TableCell>
                            <TableCell>{parish.managerName}</TableCell>
                            <TableCell>{parish.phone}</TableCell>
                            <TableCell>{formatDate(parish.createdAt)}</TableCell>
                            <TableCell onClick={(e) => e.stopPropagation()}>
                                <Tooltip title={formatMessage({ id: parish.isBlocked ? 'parishBlockedTooltip' : 'parishActiveTooltip' })}>
                                    <Switch
                                        checked={!parish.isBlocked}
                                        onChange={() => handleToggleBlock(parish)}
                                        size="small"
                                        disabled={pendingBlockId === parish.parishId}
                                    />
                                </Tooltip>
                            </TableCell>
                            <TableCell onClick={(e) => e.stopPropagation()}>
                                <Tooltip title={formatMessage({ id: 'payoutBlockToggleTooltip' })}>
                                    <Switch
                                        checked={!parish.payoutBlocked}
                                        onChange={() => handleTogglePayoutBlock(parish)}
                                        size="small"
                                        disabled={pendingPayoutId === parish.parishId}
                                    />
                                </Tooltip>
                            </TableCell>
                            <TableCell align="right">
                                {parish.user.emailVerifiedAt ? (
                                    <Tooltip title={formatMessage({ id: 'sendPasswordReset' })}>
                                        <IconButton size="small" onClick={(e) => handleSendPasswordReset(parish, e)} disabled={pendingResetId === parish.parishId}>
                                            <Icon icon={keyIcon} fontSize={18} />
                                        </IconButton>
                                    </Tooltip>
                                ) : (
                                    <Tooltip title={formatMessage({ id: 'resendSetupEmail' })}>
                                        <IconButton size="small" onClick={(e) => handleResendSetup(parish, e)} disabled={pendingResendId === parish.parishId}>
                                            <Icon icon={mailIcon} fontSize={18} />
                                        </IconButton>
                                    </Tooltip>
                                )}
                                <Tooltip title={formatMessage({ id: isAsleep(parish) ? 'wakeUp' : 'putToSleep' })}>
                                    <IconButton size="small" onClick={(e) => handleToggleSleep(parish, e)} disabled={pendingSleepId === parish.parishId}>
                                        <Icon icon={isAsleep(parish) ? sunIcon : moonIcon} fontSize={18} color={isAsleep(parish) ? 'var(--warning)' : 'var(--primary)'} />
                                    </IconButton>
                                </Tooltip>
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
            {!isLoading && parishes.length === 0 && (
                <Typography variant="body2" sx={{ color: 'var(--body)', textAlign: 'center', padding: '20px' }}>
                    {formatMessage({ id: 'noDataYet' })}
                </Typography>
            )}
        </Box>
    );
}

Parishes.getLayout = function getLayout(page: ReactNode) {
    return withAdminLayout(page);
};
