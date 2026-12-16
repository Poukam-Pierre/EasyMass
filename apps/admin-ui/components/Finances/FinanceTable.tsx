import { theme } from "@easy-messe/libs/theme";
import caretDownIcon from '@iconify-icons/ph/caret-down';
import caretUpIcon from '@iconify-icons/ph/caret-up';
import { Icon } from "@iconify/react";
import { Box, Collapse, IconButton, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import { Fragment, useState } from "react";
import { useIntl } from "react-intl";

/** What a withdrawal really cost — only sent to admins, on WITHDRAWAL rows. */
export interface WithdrawalFees {
    sent: number;
    cashoutFee: number;
    transferFee: number;
}

export interface TransactionRow {
    transactionId: string;
    createdAt: string;
    amount: number;
    balanceAfter: number;
    transactionType: 'INCOME' | 'INCOME_REVERSAL' | 'WITHDRAWAL' | 'PLATFORM_FEE' | 'ADMIN_CORRECTION' | 'PAYOUT_FEE' | 'CASHOUT_FEE';
    payment: { paymentMethod: string; status: string; currency: string } | null;
    withdrawalFees?: WithdrawalFees;
}

const statusColor: Record<string, { bg: string; color: string }> = {
    INCOME: { bg: 'rgba(92, 179, 96, 0.15)', color: 'var(--success)' },
    INCOME_REVERSAL: { bg: 'rgba(199, 0, 0, 0.15)', color: 'var(--error)' },
    WITHDRAWAL: { bg: 'rgba(255, 184, 0, 0.3)', color: 'var(--warning)' },
    PLATFORM_FEE: { bg: 'rgba(2, 109, 169, 0.3)', color: 'var(--primary)' },
    ADMIN_CORRECTION: { bg: 'rgba(156, 213, 245, 0.3)', color: 'var(--secondary)' },
    PAYOUT_FEE: { bg: 'rgba(199, 0, 0, 0.15)', color: 'var(--error)' },
    CASHOUT_FEE: { bg: 'rgba(199, 0, 0, 0.15)', color: 'var(--error)' },
};

export const showTransactionStatus = (label: string) => {
    const style = statusColor[label];
    if (!style) return undefined;
    return (
        <Typography sx={{
            bgcolor: style.bg,
            color: style.color,
            width: 'fit-content',
            borderRadius: '20px',
            padding: 1,
            fontWeight: 'bold',
        }}>
            {label}
        </Typography>
    )
}

function WithdrawalDetails({ received, fees }: { received: number; fees: WithdrawalFees }) {
    const { formatNumber, formatMessage } = useIntl()
    const money = (value: number) => formatNumber(value, { style: 'currency', currency: 'xaf' })
    const lines: { label: string; value: number; bold?: boolean }[] = [
        { label: 'withdrawalReceived', value: received },
        { label: 'withdrawalSent', value: fees.sent },
        { label: 'withdrawalCashoutFee', value: fees.cashoutFee },
        { label: 'withdrawalTransferFee', value: fees.transferFee },
        // Everything this withdrawal cost the platform: the operator's
        // cash-out fee and NotchPay's transfer fee.
        { label: 'withdrawalPlatformCost', value: fees.cashoutFee + fees.transferFee, bold: true },
    ]

    return (
        <Box sx={{ py: 1.5, px: 2, display: 'grid', gap: 0.5, maxWidth: 480 }}>
            <Typography sx={{ fontWeight: 600, mb: 0.5 }}>
                {formatMessage({ id: 'withdrawalDetailsTitle' })}
            </Typography>
            {lines.map(({ label, value, bold }) => (
                <Box key={label} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
                    <Typography variant="body2" sx={{ color: 'var(--body)', fontWeight: bold ? 600 : 400 }}>
                        {formatMessage({ id: label })}
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: bold ? 600 : 400 }}>
                        {money(value)}
                    </Typography>
                </Box>
            ))}
        </Box>
    )
}

export default function FinanceTable({ transactions }: { transactions: TransactionRow[] }) {
    const { formatNumber, formatMessage, formatDate } = useIntl()
    const titles = ['action', 'amount', 'paymentMethod', 'date', 'cashRegister']
    const [openId, setOpenId] = useState<string | null>(null)

    return (
        <Table>
            <TableHead>
                <TableRow>
                    <TableCell sx={{
                        bgcolor: theme.palette.secondary.main,
                        fontWeight: 600
                    }}>
                        No
                    </TableCell>
                    {titles.map((title, index) => (
                        <TableCell sx={{
                            bgcolor: theme.palette.secondary.main,
                            fontWeight: 600
                        }}
                            key={index}
                        >
                            {formatMessage({ id: title }).toUpperCase()}
                        </TableCell>
                    ))}
                </TableRow>
            </TableHead>
            <TableBody>
                {transactions.map(({
                    transactionId, amount, payment,
                    createdAt, transactionType, balanceAfter, withdrawalFees
                }, index) => {
                    const isOpen = openId === transactionId
                    return (
                    <Fragment key={transactionId}>
                    <TableRow
                        sx={{
                            color: 'var(--label)',
                            '& > td': withdrawalFees && isOpen ? { borderBottom: 'none' } : undefined,
                        }}
                    >
                        <TableCell>{index + 1}</TableCell>
                        <TableCell>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                {showTransactionStatus(transactionType)}
                                {withdrawalFees && (
                                    <IconButton
                                        size="small"
                                        aria-label={formatMessage({ id: 'withdrawalDetailsShow' })}
                                        aria-expanded={isOpen}
                                        onClick={() => setOpenId(isOpen ? null : transactionId)}
                                    >
                                        <Icon icon={isOpen ? caretUpIcon : caretDownIcon} />
                                    </IconButton>
                                )}
                            </Box>
                        </TableCell>
                        <TableCell sx={{
                            fontWeight: 600,
                            color: amount < 0 ? 'var(--error)' : 'var(--success)'
                        }}>{formatNumber(amount, { style: 'currency', currency: 'xaf' })}</TableCell>
                        <TableCell>{payment?.paymentMethod ?? '-'}</TableCell>
                        <TableCell>{formatDate(createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</TableCell>
                        <TableCell>{formatNumber(balanceAfter, { style: 'currency', currency: 'xaf' })}</TableCell>
                    </TableRow>
                    {withdrawalFees && (
                        <TableRow>
                            <TableCell colSpan={6} sx={{ py: 0, bgcolor: 'rgba(255, 184, 0, 0.06)', ...(isOpen ? {} : { borderBottom: 'none' }) }}>
                                <Collapse in={isOpen} timeout="auto" unmountOnExit>
                                    <WithdrawalDetails received={Math.abs(amount)} fees={withdrawalFees} />
                                </Collapse>
                            </TableCell>
                        </TableRow>
                    )}
                    </Fragment>
                    )
                })}
                {transactions.length === 0 && (
                    <TableRow>
                        <TableCell colSpan={6} sx={{ color: 'var(--body)' }}>
                            {formatMessage({ id: 'noDataYet' })}
                        </TableCell>
                    </TableRow>
                )}
            </TableBody>
        </Table>
    );
}
