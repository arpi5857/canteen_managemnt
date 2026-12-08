document.addEventListener('DOMContentLoaded', function () {
    const menuToggle = document.querySelector('.mobile-menu-toggle');
    const navigation = document.querySelector('.main-nav');

    if (menuToggle && navigation) {
        menuToggle.addEventListener('click', function () {
            navigation.classList.toggle('is-open');
        });
    }

    const sidebarToggle = document.getElementById('sidebar-toggle');
    const appSidebar = document.getElementById('app-sidebar');
    const sidebarBackdrop = document.getElementById('sidebar-backdrop');

    function closeSidebar() {
        if (appSidebar) appSidebar.classList.remove('is-open');
        if (sidebarBackdrop) sidebarBackdrop.classList.remove('is-open');
    }

    if (sidebarToggle && appSidebar) {
        sidebarToggle.addEventListener('click', function () {
            appSidebar.classList.toggle('is-open');
            if (sidebarBackdrop) sidebarBackdrop.classList.toggle('is-open');
        });
    }
    if (sidebarBackdrop) {
        sidebarBackdrop.addEventListener('click', closeSidebar);
    }

    const sidebarSearch = document.getElementById('sidebar-search');
    if (sidebarSearch) {
        sidebarSearch.addEventListener('input', function () {
            const q = sidebarSearch.value.trim().toLowerCase();
            document.querySelectorAll('.sidebar-nav .sidebar-link').forEach(function (link) {
                const text = (link.textContent || '').toLowerCase();
                const matches = !q || text.includes(q);
                const wrapper = link.closest('.sidebar-logout-form') || link;
                wrapper.style.display = matches ? '' : 'none';
            });
        });
    }

    let toastTimer;

    function showToast(msg) {
        const toast = document.getElementById('menu-toast');
        if (!toast) return;
        toast.textContent = msg;
        toast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toast.classList.remove('show');
        }, 2500);
    }

    function updateCartUI(foodId, result) {
        const countEl = document.querySelector('.cart-count');
        const navCartLink = document.querySelector('.cart-nav-icon');
        const sidebarCartCount = document.getElementById('sidebar-cart-count');
        const topbarCta = document.querySelector('.topbar-cta');

        if (typeof result.count === 'number') {
            if (sidebarCartCount) {
                sidebarCartCount.textContent = String(result.count);
            }
            if (topbarCta && topbarCta.getAttribute('href') === '/cart.php') {
                topbarCta.textContent = 'Cart (' + result.count + ')';
            }
            if (countEl) {
                countEl.textContent = String(result.count);
                countEl.style.display = result.count > 0 ? 'grid' : 'none';
            } else if (navCartLink && result.count > 0) {
                const badge = document.createElement('span');
                badge.className = 'cart-count';
                badge.textContent = String(result.count);
                navCartLink.appendChild(badge);
            }
        }

        const stickyBar = document.getElementById('sticky-cart-bar');
        const stickySummary = document.getElementById('sticky-cart-summary');
        if (stickyBar && stickySummary && typeof result.count === 'number') {
            if (result.count > 0) {
                stickyBar.classList.remove('hidden');
                stickySummary.textContent =
                    result.count + ' item' + (result.count === 1 ? '' : 's') +
                    ' in cart · ₹' + Number(result.total || 0).toFixed(2);
            } else {
                stickyBar.classList.add('hidden');
            }
        }

        document.querySelectorAll('[data-cart-control="' + foodId + '"]').forEach(function (wrap) {
            const addBtn = wrap.querySelector('.add-food-btn');
            const stepper = wrap.querySelector('.qty-stepper');
            const qtySpan = wrap.querySelector('.stepper-qty');
            const qty = Number(result.itemQty || 0);

            if (qty > 0 && stepper && qtySpan && addBtn) {
                addBtn.style.display = 'none';
                stepper.style.display = 'inline-flex';
                qtySpan.textContent = String(qty);
            } else if (addBtn && stepper) {
                addBtn.style.display = 'inline-flex';
                stepper.style.display = 'none';
            }
        });
    }

    async function sendCartAction(action, foodId, foodName) {
        const csrfToken = window.__CART_CSRF__ || '';
        const data = new URLSearchParams();
        data.append('action', action);
        data.append('food_id', foodId);
        data.append('csrf_token', csrfToken);

        const response = await fetch('/cart_action.php', {
            method: 'POST',
            body: data
        });
        const result = await response.json();
        if (result.success) {
            updateCartUI(foodId, result);
            if (action === 'add' && foodName) {
                showToast(foodName + ' added to cart!');
            } else if (action === 'decrement' && foodName) {
                showToast('Updated ' + foodName + ' quantity.');
            }
        } else {
            showToast(result.message || 'Unable to update cart.');
        }
    }

    document.querySelectorAll('.add-food-btn').forEach(function (button) {
        button.addEventListener('click', function () {
            if (button.disabled) return;
            sendCartAction('add', button.dataset.foodId, button.dataset.foodName);
        });
    });

    document.querySelectorAll('.stepper-inc').forEach(function (button) {
        button.addEventListener('click', function () {
            sendCartAction('add', button.dataset.foodId, button.dataset.foodName);
        });
    });

    document.querySelectorAll('.stepper-dec').forEach(function (button) {
        button.addEventListener('click', function () {
            sendCartAction('decrement', button.dataset.foodId, button.dataset.foodName);
        });
    });

    const idInput = document.getElementById('id_card_photo');
    const idPreview = document.getElementById('id-preview-img');
    if (idInput && idPreview) {
        idInput.addEventListener('change', function () {
            const file = idInput.files && idInput.files[0];
            if (file && file.type.startsWith('image/')) {
                const reader = new FileReader();
                reader.onload = function (e) {
                    if (e.target && typeof e.target.result === 'string') {
                        idPreview.src = e.target.result;
                        idPreview.style.display = 'block';
                    }
                };
                reader.readAsDataURL(file);
            } else {
                idPreview.style.display = 'none';
            }
        });
    }

    if (document.body.classList.contains('has-sidebar')) {
        setInterval(async function () {
            try {
                const resp = await fetch('/api/session/keepalive', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'X-Requested-With': 'fetch' }
                });
                if (!resp.ok) return;
                const data = await resp.json();
                if (data.ok) {
                    const lastEl = document.getElementById('session-last-activity');
                    const expEl = document.getElementById('session-expires-at');
                    if (lastEl && data.lastActivityAt) lastEl.textContent = data.lastActivityAt;
                    if (expEl && data.sessionExpiresAt) expEl.textContent = data.sessionExpiresAt;
                }
            } catch {
                // Silent keepalive retry on next interval
            }
        }, 4 * 60 * 1000);
    }
});