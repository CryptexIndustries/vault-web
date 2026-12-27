const response = http.get(
    `${CRYPTEX_E2E_CLOUD_URL}/invitation-devices?syncId=${output.syncId}`,
);
if (!response.ok) throw new Error(`Fixture answered ${response.status}.`);
output.invitationDevices = JSON.parse(response.body);
